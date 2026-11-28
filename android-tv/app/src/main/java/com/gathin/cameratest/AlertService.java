package com.gathin.cameratest;

import android.app.*;
import android.content.*;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.*;
import android.provider.Settings;
import android.view.*;
import android.widget.*;
import java.util.*;
import java.util.concurrent.*;

public final class AlertService extends Service {
    private static final int RUNNING=40,EVENT=41;
    private static final String STATUS_CHANNEL="security_status",ALERT_CHANNEL="security_events";
    private static final String DISMISS="com.gathin.cameratest.DISMISS",TEST="com.gathin.cameratest.TEST";
    private final AlertWindow alertWindow=new AlertWindow();
    private VivintClient.Alert activeAlert;
    private SharedPreferences.OnSharedPreferenceChangeListener preferenceListener;
    static boolean test(Context c,String camera){
        Intent i=new Intent(c,AlertService.class).setAction(TEST).putExtra("camera",camera);
        try{c.startForegroundService(i);return true;}catch(RuntimeException ignored){return false;}
    }
    private void diagnostic(String result){
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("test",result).apply();
    }
    private final Handler ui=new Handler(Looper.getMainLooper());
    private ScheduledExecutorService worker;
    private final Set<String> seen=new LinkedHashSet<>();
    private long started;
    private volatile boolean running;
    private static volatile boolean monitoring;
    static boolean monitoring(){return monitoring;}
    private SharedPreferences diagnostics(){return getSharedPreferences("alert_diagnostics",MODE_PRIVATE);}
    private long nextPollAllowed;
    private AlertPreferences options;
    private SessionVault vault;
    private WindowManager windows;
    private View overlay;
    private Runnable expiry;
    private BroadcastReceiver screenReceiver;
    static void start(Context c){
        try{c.startForegroundService(new Intent(c,AlertService.class));}catch(RuntimeException ignored){}
    }
    static void stop(Context c){
        c.stopService(new Intent(c,AlertService.class));
        NotificationManager nm=c.getSystemService(NotificationManager.class);
        if(nm!=null){nm.cancel(EVENT);nm.cancel(RUNNING);}
    }
    private NotificationManager nm(){return getSystemService(NotificationManager.class);}
    private static final Map<String,Ticket> tickets=new LinkedHashMap<>();
    private static final class Ticket{
        final String camera;final long expires;
        Ticket(String c,long lifetime){camera=c;expires=SystemClock.elapsedRealtime()+lifetime;}
    }
    private static synchronized String ticket(String camera,long lifetime){
        String token=UUID.randomUUID().toString();tickets.put(token,new Ticket(camera,lifetime));
        while(tickets.size()>32)tickets.remove(tickets.keySet().iterator().next());return token;
    }
    static synchronized String consume(Intent intent){
        if(intent==null)return null;
        String token=intent.getStringExtra("alertTicket");intent.removeExtra("alertTicket");intent.removeExtra("camera");
        Ticket t=token==null?null:tickets.remove(token);
        return t!=null&&t.expires>=SystemClock.elapsedRealtime()?t.camera:null;
    }
    private PendingIntent open(String camera){return open(camera,30000L);}
    private PendingIntent open(String camera,long lifetime){
        Intent i=new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if(camera!=null)i.putExtra("alertTicket",ticket(camera,lifetime));
        return PendingIntent.getActivity(this,camera==null?100:101,i,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
    }
    @Override public void onCreate(){
        super.onCreate();
        options=new AlertPreferences(this);vault=new SessionVault(this);
        windows=getSystemService(WindowManager.class);
        NotificationChannel status=new NotificationChannel(STATUS_CHANNEL,"Security monitoring",NotificationManager.IMPORTANCE_LOW);
        status.setSound(null,null);status.enableVibration(false);
        NotificationChannel events=new NotificationChannel(ALERT_CHANNEL,"Security alerts",NotificationManager.IMPORTANCE_HIGH);
        events.setSound(null,null);events.enableVibration(false);events.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        nm().createNotificationChannel(status);nm().createNotificationChannel(events);
        screenReceiver=new BroadcastReceiver(){@Override public void onReceive(Context c,Intent i){clearPopup();if(worker==null)stopSelf();}};
        IntentFilter filter=new IntentFilter(Intent.ACTION_SCREEN_OFF);
        if(Build.VERSION.SDK_INT>=33)registerReceiver(screenReceiver,filter,Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(screenReceiver,filter);
        preferenceListener=(prefs,key)->ui.post(()->{
            if(activeAlert!=null&&!"test".equals(activeAlert.key)&&(!options.enabled()||!options.matches(activeAlert)))clearPopup();
        });
        options.prefs.registerOnSharedPreferenceChangeListener(preferenceListener);
    }
    private Notification status(String label){
        return new Notification.Builder(this,STATUS_CHANNEL).setSmallIcon(com.gathin.cameratest.R.drawable.ic_security)
            .setContentTitle("VintLens").setContentText(label).setContentIntent(open(null))
            .setOngoing(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE).build();
    }
    @Override public int onStartCommand(Intent i,int flags,int id){
        if(i!=null&&DISMISS.equals(i.getAction())){
            dismissPopup();
            return START_NOT_STICKY;
        }
        boolean test=i!=null&&TEST.equals(i.getAction());
        if(!vault.exists()||(!options.enabled()&&!test)){if(test)diagnostic("Sign in to VintLens before testing.");stopSelf();return START_NOT_STICKY;}
        try{startForeground(RUNNING,status(options.enabled()?"Monitoring selected camera events":"Testing notification"));}
        catch(RuntimeException e){if(test)diagnostic("Foreground service failed: "+e.getClass().getSimpleName());stopSelf();return START_NOT_STICKY;}
        if(options.enabled()&&worker==null){
            started=System.currentTimeMillis();running=true;monitoring=true;
            worker=Executors.newSingleThreadScheduledExecutor();
            worker.scheduleWithFixedDelay(this::poll,0,30,TimeUnit.SECONDS);
        }
        if(test){
            String camera=i.getStringExtra("camera");
            if(camera==null){diagnostic("No test camera supplied.");}
            else if(!MainActivity.visible&&!awake()){diagnostic("TV is not interactive.");}
            else if(activeAlert!=null&&!"test".equals(activeAlert.key))diagnostic("A real alert is already showing. Dismiss it before testing.");
            else if(!showEvent(new VivintClient.Alert("test",camera,"Test notification","Demo",System.currentTimeMillis()))&&worker==null)stopSelf();
            if(activeAlert==null&&worker==null)stopSelf();
        }
        return options.enabled()?START_STICKY:START_NOT_STICKY;
    }
    private boolean awake(){
        PowerManager power=getSystemService(PowerManager.class);
        KeyguardManager keyguard=getSystemService(KeyguardManager.class);
        return power!=null&&power.isInteractive()&&(keyguard==null||!keyguard.isKeyguardLocked());
    }
    private void poll(){
        if(!running)return;
        if(!options.enabled()||!vault.usable()){ui.post(this::stopSelf);return;}
        if(!awake()||System.currentTimeMillis()<nextPollAllowed)return;
        try{
            diagnostics().edit().putLong("lastAttempt",System.currentTimeMillis()).putString("pollState","Checking history").apply();
            VivintClient.AlertBatch batch=vault.use(client->client.alerts(options.get("historyLocalTime",false)));
            if(!running||!vault.exists())return;
            SharedPreferences.Editor info=diagnostics().edit().putString("pollReport",batch.stats.report());
            if(batch.stats.historyResponses>0)info.putLong("lastSuccess",System.currentTimeMillis());
            info.putString("pollState",batch.stats.historyResponses==0?"No compatible history response":batch.stats.historyFailures>0?"Partial history response":"History retrieved").apply();
            if(batch.stats.historyResponses==0){nextPollAllowed=System.currentTimeMillis()+120000L;return;}
            List<VivintClient.Alert> events=batch.events;
            events.sort(Comparator.comparingLong(a->a.time));
            VivintClient.Alert newest=null;
            int eligible=0,duplicates=0,beforeStart=0,blocked=0;
            for(VivintClient.Alert a:events){
                if(!seen.add(a.key)){duplicates++;continue;}
                if(a.time<started){beforeStart++;continue;}
                if(!options.matches(a)){blocked++;continue;}
                eligible++;
                if(newest==null||AlertWindow.prefer(a.kind,a.arm,a.time,newest.kind,newest.arm,newest.time))newest=a;
            }
            while(seen.size()>300){Iterator<String> it=seen.iterator();it.next();it.remove();}
            diagnostics().edit().putInt("eligible",eligible)
                .putString("filterReport","Recent matched: "+events.size()+" · duplicates: "+duplicates
                    +" · before start: "+beforeStart+" · blocked by settings: "+blocked+" · other eligible events grouped: "+Math.max(0,eligible-1)).apply();
            if(newest!=null){
                VivintClient.Alert event=newest;
                ui.post(()->deliverReal(event));
            }
        }catch(Exception e){
            diagnostics().edit().putString("pollState","History request failed; retry in two minutes").putInt("eligible",0).apply();
            nextPollAllowed=System.currentTimeMillis()+120000L;
            if(!vault.exists())ui.post(this::stopSelf);
        }
    }
    private static String alertPanel(VivintClient.Alert event){
        int separator=event.key.indexOf(':');
        return separator>0?event.key.substring(0,separator):null;
    }
    private void deliverReal(VivintClient.Alert event){
        if(!running||!awake()||!options.enabled()||!options.matches(event)||!vault.exists())return;
        if(MainActivity.visible&&!MainActivity.foregroundAlertAllowed()){
            diagnostics().edit().putString("delivery","In-app alert withheld on locked or inactive screen").apply();return;
        }
        long now=SystemClock.elapsedRealtime();
        String panel=alertPanel(event);
        if(!alertWindow.allows(event.kind,event.arm,panel,now)){
            diagnostics().edit().putString("priorityDecision","Suppressed equal/lower-priority "+event.kind+" ("+event.arm+") · "+((alertWindow.remaining(now)+999)/1000)+"s remaining").apply();
            return;
        }
        boolean replacing=activeAlert!=null;
        if(showEvent(event)){
            alertWindow.delivered(event.kind,event.arm,panel,now,options.durationMs());
            diagnostics().edit().putString("priorityDecision",(replacing?"Replaced active popup with ":"Displayed ")+event.kind+" ("+event.arm+", priority "+AlertWindow.priority(event.kind,event.arm)+"/4)").apply();
        }
    }
    private boolean showEvent(VivintClient.Alert a){
        boolean test="test".equals(a.key);
        long duration=options.durationMs();
        clearPopup();
        boolean granted=Settings.canDrawOverlays(this);
        boolean overlayShown=false;
        if(granted&&(test||options.get("overlay",false)))overlayShown=showOverlay(a);
        boolean posted=false,toast=false;
        String error="";
        if(!overlayShown){
            try{
                PendingIntent dismiss=PendingIntent.getService(this,102,new Intent(this,AlertService.class).setAction(DISMISS),
                    PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
                PendingIntent view=open(a.camera,duration);
                Notification n=new Notification.Builder(this,ALERT_CHANNEL)
                    .setSmallIcon(R.drawable.ic_security).setContentTitle("VintLens: "+a.kind)
                    .setContentText(a.camera+" · "+a.arm).setContentIntent(view)
                    .addAction(new Notification.Action.Builder(null,"View",view).build())
                    .addAction(new Notification.Action.Builder(null,"Dismiss",dismiss).build())
                    .setTimeoutAfter(duration).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE).build();
                if(nm().areNotificationsEnabled()){nm().notify(EVENT,n);posted=true;}
            }catch(RuntimeException e){error=" · "+e.getClass().getSimpleName();}
            if(!posted&&MainActivity.visible&&!test)toast=MainActivity.foregroundAlert(a.kind);
        }
        boolean delivered=overlayShown||posted||toast;
        if(delivered){
            activeAlert=a;
            expiry=()->{clearPopup();if(worker==null)stopSelf();};
            ui.postDelayed(expiry,duration);
        }
        if(!test)diagnostics().edit().putString("delivery",overlayShown?"Overlay submitted":posted?"System notification submitted":toast?"In-app toast submitted":"No popup submitted; check TV permissions").apply();
        if(test)diagnostic((overlayShown?"Overlay window added":granted?"Overlay window failed":"Overlay permission not granted")
            +" · "+(overlayShown?"No duplicate system alert":posted?"System notification submitted":"System notification not submitted")+error
            +" · Timeout "+options.durationSeconds()+" seconds. TV firmware may hide a submitted window.");
        return delivered;
    }
    private int dp(int v){return Math.round(v*getResources().getDisplayMetrics().density);}
    private GradientDrawable popupButtonBackground(int color,int edge){
        GradientDrawable bg=new GradientDrawable();bg.setColor(color);bg.setCornerRadius(dp(8));bg.setStroke(dp(2),edge);return bg;
    }
    private Button popupButton(String name,boolean primary){
        Button b=new Button(this);b.setAllCaps(false);b.setText(name);b.setTextSize(14);b.setTextColor(primary?0xff102030:Color.WHITE);
        StateListDrawable bg=new StateListDrawable();
        bg.addState(new int[]{android.R.attr.state_focused},popupButtonBackground(primary?0xffd8f3ff:0xff344b61,0xff9edcff));
        bg.addState(new int[]{},popupButtonBackground(primary?0xffa3ddff:0xff263749,0xff526a80));
        b.setBackground(bg);b.setFocusable(true);return b;
    }
    private boolean showOverlay(VivintClient.Alert a){
        hideOverlay();
        try{
            LinearLayout box=new LinearLayout(this){
                @Override public boolean dispatchKeyEvent(KeyEvent e){
                    if(e.getKeyCode()==KeyEvent.KEYCODE_BACK){if(e.getAction()==KeyEvent.ACTION_UP){dismissPopup();}return true;}
                    return super.dispatchKeyEvent(e);
                }
            };
            box.setOrientation(LinearLayout.VERTICAL);box.setPadding(dp(16),dp(12),dp(16),dp(12));
            GradientDrawable bg=new GradientDrawable();bg.setColor(0xff172130);bg.setCornerRadius(dp(12));bg.setStroke(dp(1),0xff6e899e);box.setBackground(bg);
            TextView heading=new TextView(this);heading.setText("VintLens");heading.setTextColor(0xff9edcff);heading.setTextSize(15);box.addView(heading);
            TextView detail=new TextView(this);detail.setText(a.kind+"\n"+a.camera+" · "+a.arm);detail.setTextColor(Color.WHITE);detail.setTextSize(18);box.addView(detail);
            LinearLayout actions=new LinearLayout(this);
            Button no=popupButton("Dismiss",false);no.setOnClickListener(v->dismissPopup());
            Button yes=popupButton("View live",true);yes.setOnClickListener(v->{
                dismissPopup();
                try{open(a.camera).send();}catch(PendingIntent.CanceledException ignored){}
            });
            LinearLayout.LayoutParams noParams=new LinearLayout.LayoutParams(0,dp(44),1);noParams.setMargins(0,dp(10),dp(5),0);
            LinearLayout.LayoutParams yesParams=new LinearLayout.LayoutParams(0,dp(44),1);yesParams.setMargins(dp(5),dp(10),0,0);
            actions.addView(no,noParams);actions.addView(yes,yesParams);box.addView(actions);
            WindowManager.LayoutParams p=new WindowManager.LayoutParams(dp(360),WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL|WindowManager.LayoutParams.FLAG_SECURE,PixelFormat.TRANSLUCENT);
            p.gravity=Gravity.TOP|Gravity.RIGHT;p.x=dp(24);p.y=dp(24);
            windows.addView(box,p);overlay=box;no.requestFocus();
            return true;
        }catch(RuntimeException e){hideOverlay();return false;}
    }
    private void dismissPopup(){clearPopup();if(worker==null)stopSelf();}
    private void clearPopup(){hideOverlay();nm().cancel(EVENT);activeAlert=null;}
    private void hideOverlay(){
        if(expiry!=null){ui.removeCallbacks(expiry);expiry=null;}
        if(overlay!=null){try{windows.removeView(overlay);}catch(RuntimeException ignored){}overlay=null;}
    }
    @Override public void onDestroy(){
        running=false;monitoring=false;
        if(worker!=null){worker.shutdownNow();worker=null;}
        clearPopup();ui.removeCallbacksAndMessages(null);
        if(preferenceListener!=null)options.prefs.unregisterOnSharedPreferenceChangeListener(preferenceListener);
        if(screenReceiver!=null)try{unregisterReceiver(screenReceiver);}catch(RuntimeException ignored){}
        nm().cancel(EVENT);stopForeground(true);super.onDestroy();
    }
    @Override public IBinder onBind(Intent i){return null;}
}

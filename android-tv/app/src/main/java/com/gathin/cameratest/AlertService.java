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
    private volatile VivintClient.Alert activeAlert;
    private SharedPreferences.OnSharedPreferenceChangeListener preferenceListener;
    static boolean test(Context c,String camera){return test(c,camera,false);}
    static boolean test(Context c,String camera,boolean delayed){
        Intent i=new Intent(c,AlertService.class).setAction(TEST).putExtra("camera",camera).putExtra("delayed",delayed);
        try{c.startForegroundService(i);return true;}catch(RuntimeException ignored){return false;}
    }
    private void diagnostic(String result){
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("test",result).apply();
    }
    private final Handler ui=new Handler(Looper.getMainLooper());
    private ScheduledExecutorService worker,motionWorker;
    private volatile LocalMotionMonitor localMotion;
    private volatile Map<String,String> localArms=Collections.emptyMap();
    private volatile long localArmsAt;
    private volatile String localArmsSession="";
    private AlertExtras extras;
    private int failedPolls;
    private volatile RealtimeSubscriber realtime;
    private final java.util.concurrent.atomic.AtomicBoolean validatingDing=new java.util.concurrent.atomic.AtomicBoolean();
    private long lastDingCheck=-10000L;
    private final java.util.concurrent.atomic.AtomicLong cameraHintAt=new java.util.concurrent.atomic.AtomicLong();
    private long lastHintPoll=-10000L;
    private final Map<String,Long> recentPushDoorbells=new HashMap<>(),recentHistoryDoorbells=new HashMap<>();
    private final ExecutorService previewWorker=Executors.newSingleThreadExecutor();
    private org.videolan.libvlc.LibVLC previewVlc;
    private org.videolan.libvlc.MediaPlayer previewPlayer;
    private org.videolan.libvlc.Media previewMedia;
    private volatile int previewGeneration;
    private java.io.File popupClip;
    private LocalEventPreview pendingLocalPreview;
    private TextView localClipStatus;
    private Button localReplay;
    private boolean localFirstFrame;
    private final LocalClipHandoff localClipHandoff=new LocalClipHandoff();
    private Runnable localPreparationTimeout;
    private android.graphics.Bitmap localPopupBitmap;
    private androidx.media3.exoplayer.ExoPlayer popupStream;
    private androidx.media3.ui.AspectRatioFrameLayout popupStreamFrame;
    private TextureView popupTexture;
    private ImageView popupImage;
    private Runnable historicalGuard;
    private Runnable previewGuard;
    private android.media.ToneGenerator tone;
    private long started;
    private volatile boolean running;
    private static volatile boolean monitoring;
    static boolean monitoring(){return monitoring;}
    private SharedPreferences diagnostics(){return getSharedPreferences("alert_diagnostics",MODE_PRIVATE);}
    private long nextPollAllowed,lastPollFinished=-1;
    private AlertPreferences options;
    private SessionVault vault;
    private WindowManager windows;
    private View overlay;
    private Runnable expiry,pendingTest;
    private long popupShownAt,popupDeadline;
    private TextView popupCountdown;
    private Runnable countdownTick;
    private boolean previewOutput;
    private ProgressBar previewLoading;
    private long previewRequestedAt,previewPlayerAt;
    private boolean previewFallbackReported;
    private boolean previewCacheHit;
    private long previewLookupMs;
    private long previewReadySince,lastPreviewFrames,lastPreviewFrameAt;
    private boolean autoOpenRequested;
    private Runnable previewTimeout;
    private BroadcastReceiver screenReceiver;
    static void start(Context c){
        try{c.startForegroundService(new Intent(c,AlertService.class));}catch(RuntimeException ignored){}
    }
    static void dismiss(Context c){
        try{c.startService(new Intent(c,AlertService.class).setAction(DISMISS));}catch(RuntimeException ignored){}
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
        java.io.File[] stale=new java.io.File(getCacheDir(),"popup-clips").listFiles();if(stale!=null)for(java.io.File file:stale)LocalEventPreview.deleteOwned(file);
        options=new AlertPreferences(this);vault=new SessionVault(this);extras=new AlertExtras(this);
        windows=getSystemService(WindowManager.class);
        NotificationChannel status=new NotificationChannel(STATUS_CHANNEL,"Security monitoring",NotificationManager.IMPORTANCE_LOW);
        status.setSound(null,null);status.enableVibration(false);
        NotificationChannel events=new NotificationChannel(ALERT_CHANNEL,"Security alerts",NotificationManager.IMPORTANCE_HIGH);
        events.setSound(null,null);events.enableVibration(false);events.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        nm().createNotificationChannel(status);nm().createNotificationChannel(events);
        screenReceiver=new BroadcastReceiver(){@Override public void onReceive(Context c,Intent i){
            if(Intent.ACTION_SCREEN_OFF.equals(i.getAction())){stopRealtime();closePopup("TV screen turned off");if(worker==null)stopSelf();}
            else refreshRealtime();
        }};
        IntentFilter filter=new IntentFilter(Intent.ACTION_SCREEN_OFF);filter.addAction(Intent.ACTION_SCREEN_ON);
        if(Build.VERSION.SDK_INT>=33)registerReceiver(screenReceiver,filter,Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(screenReceiver,filter);
        preferenceListener=(prefs,key)->ui.post(()->{
            if(activeAlert!=null&&!"test".equals(activeAlert.key)&&(!options.enabled()||!options.matches(activeAlert)))closePopup("Notification preferences changed");
            if(AlertPreferences.isLocalMotion(activeAlert)){if("localPreview51".equals(key)||!options.localMotionMatches(activeAlert,vault.sessionMarker()))closePopup("Local alert preferences changed");}
            else if(!options.previewEnabled()||"previewMode".equals(key))stopPreview();
            refreshRealtime();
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
            return options.enabled()&&worker!=null?START_STICKY:START_NOT_STICKY;
        }
        boolean test=i!=null&&TEST.equals(i.getAction());
        if(!vault.exists()||(!options.enabled()&&!test)){if(test)diagnostic("Sign in to VintLens before testing.");stopSelf();return START_NOT_STICKY;}
        try{startForeground(RUNNING,status(options.enabled()?"Monitoring selected camera events":"Testing notification"));}
        catch(RuntimeException e){if(test)diagnostic("Foreground service failed: "+e.getClass().getSimpleName());stopSelf();return START_NOT_STICKY;}
        if(options.enabled()&&worker==null){
            started=System.currentTimeMillis();running=true;monitoring=true;
            worker=Executors.newSingleThreadScheduledExecutor();
            worker.scheduleWithFixedDelay(this::pollIfDue,0,1,TimeUnit.SECONDS);
        }
        if(options.enabled()&&motionWorker==null){
            localMotion=new LocalMotionMonitor(this,vault,options);
            motionWorker=Executors.newSingleThreadScheduledExecutor();
            motionWorker.scheduleWithFixedDelay(this::checkLocalMotion,0,500,TimeUnit.MILLISECONDS);
        }
        refreshRealtime();
        if(test){
            String camera=i.getStringExtra("camera");
            if(pendingTest!=null){ui.removeCallbacks(pendingTest);pendingTest=null;}
            if(i.getBooleanExtra("delayed",false)){
                diagnostic("Test scheduled in 15 seconds; switch to YouTube now.");
                pendingTest=()->{pendingTest=null;runTest(camera);};
                ui.postDelayed(pendingTest,15000L);
            }else runTest(camera);
        }
        return options.enabled()?START_STICKY:START_NOT_STICKY;
    }
    private String motionBlock(){
        if(!running||!options.enabled())return "Notifications disabled";
        if(!options.localDetectionEnabled())return "Local detection disabled";
        if(options.localQuietNow())return "Local detection pause schedule";
        if(!awake())return "TV asleep or locked";
        if(!vault.usable())return "Vivint session expired";
        if(!MainActivity.motionForegroundAllowed())return "Camera playback or protected screen open";
        if(!previewAuthorized())return "Camera PIN authorization required";
        if(options.get("lowMemory",false)&&!MainActivity.motionTestActive())return "Low-memory mode enabled";
        if(activeAlert!=null&&!MainActivity.motionTestActive())return "Another notification is active";
        return "";
    }
    private void checkLocalMotion(){
        LocalMotionMonitor monitor=localMotion;if(monitor==null||localClipHandoff.deliveryPending())return;
        try{
            boolean test=MainActivity.motionTestActive();
            String marker=vault.sessionMarker();
            String block=motionBlock();
            VivintClient.Alert active=activeAlert;
            if(active!=null&&localClipHandoff.requested(active.key)){
                if(!localClipHandoff.canPoll(active.key))return;
                if(!monitor.awaitingLiveClip(block,active,marker)){
                    if(localClipHandoff.markResult(active.key))ui.post(()->failDeferredLocalClip(active.key,"Recording request unavailable · Snapshot shown"));
                    monitor.pause("Paused · Local preview no longer eligible");return;
                }
                LocalEventPreview ready=monitor.pollLiveClip();
                if(ready!=null){
                    if(!localClipHandoff.markResult(active.key)||!ui.post(()->applyDeferredLocalClip(ready)))ready.close();
                }
                return;
            }
            VivintClient.Alert event=monitor.tick(block,test,marker.equals(localArmsSession)?localArms:Collections.emptyMap(),localArmsAt);
            LocalEventPreview captured=monitor.takeEventPreview();
            final boolean live=diagnostics().getString("liveEngine54","").startsWith("Live");
            if(event!=null){
                if(!localClipHandoff.beginDelivery(event.key)){if(captured!=null)captured.close();return;}
                boolean posted=ui.post(()->{
                    pendingLocalPreview=captured;
                    try{
                        if(!MainActivity.motionTestActive()&&motionBlock().isEmpty()&&marker.equals(vault.sessionMarker())&&options.localMotionMatches(event,marker)){
                            long now=System.currentTimeMillis();deliverReal(event,now,now,0,0,live?"VintLens live detection":"VintLens buffered detection");
                        }else diagnostics().edit().putString("motionDecision","Alert suppressed: settings or authorization changed").apply();
                    }finally{pendingLocalPreview=null;if(captured!=null)captured.close();localClipHandoff.finishDelivery(event.key);}
                });
                if(!posted){if(captured!=null)captured.close();localClipHandoff.finishDelivery(event.key);}
            }else if(captured!=null)captured.close();
        }catch(RuntimeException|LinkageError e){
            VivintClient.Alert active=activeAlert;
            if(active!=null&&localClipHandoff.markResult(active.key))ui.post(()->failDeferredLocalClip(active.key,"Recording preparation failed · Snapshot shown"));
            monitor.pause("Motion analysis failed ("+e.getClass().getSimpleName()+")");
        }
    }
    private void runTest(String camera){
        if(camera==null)diagnostic("No test camera supplied.");
        else if(!awake()||!vault.exists())diagnostic("TV or session is unavailable.");
        else if(activeAlert!=null&&!"test".equals(activeAlert.key))diagnostic("A real alert is already showing. Dismiss it before testing.");
        else showEvent(new VivintClient.Alert("test",camera,"Test notification","Demo",System.currentTimeMillis()));
        if(activeAlert==null&&worker==null)stopSelf();
    }
    private boolean awake(){
        PowerManager power=getSystemService(PowerManager.class);
        KeyguardManager keyguard=getSystemService(KeyguardManager.class);
        return power!=null&&power.isInteractive()&&(keyguard==null||!keyguard.isKeyguardLocked());
    }
    private void refreshRealtime(){
        if(!running||!options.enabled()||!options.realtime()||!awake()||!vault.exists()){stopRealtime();return;}
        if(realtime!=null)return;
        RealtimeSubscriber source=new RealtimeSubscriber(vault,new RealtimeSubscriber.Listener(){
            public void status(String message){if(running&&options.realtime())diagnostics().edit().putString("realtimeState",message).apply();}
            public void signals(int messages,int dings,int visitors){if(!running||!options.realtime())return;
                SharedPreferences d=diagnostics();d.edit().putInt("realtimeMessages",d.getInt("realtimeMessages",0)+messages)
                    .putInt("realtimeDings",d.getInt("realtimeDings",0)+dings).putInt("realtimeVisitors",d.getInt("realtimeVisitors",0)+visitors)
                    .putLong("realtimeLast",System.currentTimeMillis()).apply();}
            public void doorbell(RealtimeSubscriber source,RealtimeSubscriber.Config config,String session,RealtimeSubscriber.Ding ding){queueDing(source,config,session,ding);}
            public void cameraHint(RealtimeSubscriber source,String session,String panel,String device,long time){
                if(source!=realtime||!running||!options.realtime()||!RealtimeSubscriber.fresh(time,System.currentTimeMillis())||!session.equals(vault.sessionMarker()))return;
                cameraHintAt.accumulateAndGet(SystemClock.elapsedRealtime()+1,Math::max);
                diagnostics().edit().putString("realtimeDecision","Camera update received; expedited history verification pending").apply();
            }
        });
        realtime=source;diagnostics().edit().putString("realtimeState","Starting subscription").apply();source.start();
    }
    private void stopRealtime(){cameraHintAt.set(0);RealtimeSubscriber source=realtime;realtime=null;if(source!=null)source.close();
        if(options!=null)diagnostics().edit().putString("realtimeState",options.realtime()?"Paused; history fallback":"Disabled; history polling").apply();}
    private void queueDing(RealtimeSubscriber source,RealtimeSubscriber.Config config,String session,RealtimeSubscriber.Ding ding){
        ScheduledExecutorService executor=worker;
        if(source!=realtime||!running||executor==null||!validatingDing.compareAndSet(false,true))return;
        try{executor.execute(()->{
            try{
                long now=SystemClock.elapsedRealtime();
                if(source!=realtime||!running||!options.realtime()||!awake()||now<nextPollAllowed||now-lastDingCheck<5000L||!RealtimeSubscriber.fresh(ding.time,System.currentTimeMillis())||!session.equals(vault.sessionMarker()))return;
                lastDingCheck=now;
                long requested=System.currentTimeMillis(),startedAt=SystemClock.elapsedRealtime();
                VivintClient.Alert a=vault.use(client->client.realtimeDoorbell(config,ding));
                long received=System.currentTimeMillis(),duration=SystemClock.elapsedRealtime()-startedAt;
                if(a==null){diagnostics().edit().putString("realtimeDecision","Doorbell signal could not be matched to a current authorized camera").apply();return;}
                if(source!=realtime||!session.equals(vault.sessionMarker())||!RealtimeSubscriber.fresh(a.time,received)||a.time<started)return;
                if(!options.matches(a)){diagnostics().edit().putString("realtimeDecision","Doorbell signal filtered by preferences").apply();return;}
                if(crossDuplicate(a,true)||!extras.first(a.key,received)){diagnostics().edit().putString("realtimeDecision","Doorbell already seen in history or real time").apply();return;}
                diagnostics().edit().putString("realtimeDecision","Authorized doorbell signal; submitting popup").apply();
                ui.post(()->{if(source==realtime&&options.realtime())deliverReal(a,requested,received,duration,0,"PubNub");});
            }catch(Exception e){if(AlertTiming.rateLimited(e))backoff();diagnostics().edit().putString("realtimeDecision","Validation failed; history fallback").apply();}
            finally{validatingDing.set(false);}
        });}catch(RejectedExecutionException e){validatingDing.set(false);}
    }
    private boolean crossDuplicate(VivintClient.Alert a,boolean push){
        if(!"Doorbell pressed".equals(a.kind))return false;
        String key=AlertExtras.hash(AlertExtras.panel(a.key)+":"+a.camera.toLowerCase(Locale.ROOT));
        Map<String,Long> own=push?recentPushDoorbells:recentHistoryDoorbells,other=push?recentHistoryDoorbells:recentPushDoorbells;
        long now=System.currentTimeMillis();own.entrySet().removeIf(e->now-e.getValue()>600000L);other.entrySet().removeIf(e->now-e.getValue()>600000L);
        Long previous=other.get(key);boolean duplicate=previous!=null&&RealtimeSubscriber.crossSourceDuplicate(previous,a.time);
        if(!duplicate)own.put(key,a.time);return duplicate;
    }
    private void pollIfDue(){
        if(!running)return;
        long now=SystemClock.elapsedRealtime();
        if(now<nextPollAllowed)return;
        long hint=cameraHintAt.get();
        boolean push=options.realtime()&&hint>0&&now-hint<=45000L&&now-lastHintPoll>=5000L&&awake();
        if(hint>0&&now-hint>45000L)cameraHintAt.compareAndSet(hint,0);
        if(!push&&!AlertTiming.due(lastPollFinished,now,options.pollSeconds()))return;
        if(push){cameraHintAt.compareAndSet(hint,0);lastHintPoll=now;}
        try{poll(push);}finally{lastPollFinished=SystemClock.elapsedRealtime();}
    }
    private void poll(boolean pushHint){
        if(!running)return;
        if(!options.enabled()||!vault.usable()){ui.post(this::stopSelf);return;}
        if(!awake()){diagnostics().edit().putString("pollState","Paused: TV not interactive or keyguard locked").apply();return;}
        android.net.ConnectivityManager network=(android.net.ConnectivityManager)getSystemService(CONNECTIVITY_SERVICE);
        if(network!=null&&network.getActiveNetwork()==null){diagnostics().edit().putString("pollState","Network unavailable; waiting to reconnect").apply();return;}
        try{
            long requestedAt=System.currentTimeMillis(),requestStart=SystemClock.elapsedRealtime();
            long previousSuccess=diagnostics().getLong("lastSuccess",0);
            diagnostics().edit().putLong("lastAttempt",requestedAt).putString("pollState",pushHint?"Checking history after PubNub camera update":"Checking history").apply();
            String motionSession=vault.sessionMarker();
            VivintClient.AlertBatch batch=vault.use(client->client.alerts(options.get("historyLocalTime",false)));
            long receivedAt=System.currentTimeMillis(),requestMs=SystemClock.elapsedRealtime()-requestStart;
            localArms=Collections.unmodifiableMap(new HashMap<>(batch.cameraArms));localArmsSession=motionSession;localArmsAt=SystemClock.elapsedRealtime();
            if(!running||!vault.exists())return;
            SharedPreferences.Editor info=diagnostics().edit().putString("pollReport",batch.stats.report()).putLong("lastRequestMs",requestMs);
            if(batch.stats.historyResponses>0)info.putLong("lastSuccess",receivedAt);
            info.putString("pollState",batch.stats.historyResponses==0?"No compatible history response":batch.stats.historyFailures>0?"Partial history response":"History retrieved").apply();
            if(batch.stats.historyResponses==0){backoff();return;}
            if(batch.stats.historyFailures>0)backoff();else{failedPolls=0;nextPollAllowed=0;diagnostics().edit().putString("retryDelay","None").apply();}
            List<VivintClient.Alert> events=batch.events;
            events.sort(Comparator.comparingLong(a->a.time));
            VivintClient.Alert newest=null;
            int eligible=0,duplicates=0,beforeStart=0,blocked=0;
            for(VivintClient.Alert a:events){
                if(a.time<started){beforeStart++;continue;}
                if(!extras.first(a.key,System.currentTimeMillis())){duplicates++;continue;}
                if(!options.matches(a)){blocked++;extras.record(a.kind,"Suppressed by notification settings");continue;}
                if(crossDuplicate(a,false)){duplicates++;continue;}
                eligible++;
                if(newest==null)newest=a;
                else if(AlertWindow.prefer(a.kind,a.arm,a.time,newest.kind,newest.arm,newest.time)){extras.record(newest.kind,"Grouped under higher-priority or newer event");newest=a;}
                else extras.record(a.kind,"Grouped under higher-priority or newer event");
            }
            diagnostics().edit().putInt("eligible",eligible)
                .putString("filterReport","Recent matched: "+events.size()+" · duplicates: "+duplicates
                    +" · before start: "+beforeStart+" · blocked by settings: "+blocked+" · other eligible events grouped: "+Math.max(0,eligible-1)).apply();
            if(newest!=null){
                VivintClient.Alert event=newest;
                ui.post(()->deliverReal(event,requestedAt,receivedAt,requestMs,previousSuccess,pushHint?"PubNub-triggered history":"History"));
            }
        }catch(Exception e){
            diagnostics().edit().putString("pollState",AlertTiming.rateLimited(e)?"Vivint rate limit; retry with backoff":"History request failed; retry with backoff").putInt("eligible",0).apply();
            backoff();
            if(!vault.exists())ui.post(this::stopSelf);
        }
    }
    private void backoff(){failedPolls=Math.min(5,failedPolls+1);long delay=AlertTiming.backoffMs(failedPolls);nextPollAllowed=SystemClock.elapsedRealtime()+delay;diagnostics().edit().putString("retryDelay","Backing off "+(delay/1000L)+" seconds").apply();}
    private static String alertPanel(VivintClient.Alert event){
        int separator=event.key.indexOf(':');
        return separator>0?event.key.substring(0,separator):null;
    }
    private void deliverReal(VivintClient.Alert event,long requestedAt,long receivedAt,long requestMs,long previousSuccess,String source){
        if(!running||!awake()||!options.enabled()||!options.matches(event)||!vault.exists()||(AlertPreferences.isLocalMotion(event)&&!options.localMotionMatches(event,vault.sessionMarker()))){
            diagnostics().edit().putString("delivery","Event suppressed before popup: service, screen, preferences or session changed").apply();return;
        }
        if(MainActivity.visible&&!MainActivity.foregroundAlertAllowed()){
            diagnostics().edit().putString("delivery","In-app alert withheld on locked or inactive screen").apply();extras.record(event.kind,"Withheld on locked screen");return;
        }
        long now=SystemClock.elapsedRealtime();
        String panel=alertPanel(event);
        if(!alertWindow.allows(event.kind,event.arm,panel,now)){
            diagnostics().edit().putString("priorityDecision","Suppressed equal/lower-priority "+event.kind+" ("+event.arm+") · "+((alertWindow.remaining(now)+999)/1000)+"s remaining").apply();
            extras.record(event.kind,"Suppressed during active priority window");if(AlertPreferences.isLocalMotion(event))diagnostics().edit().putString("motionDecision","Suppressed by active notification priority").apply();return;
        }
        boolean replacing=activeAlert!=null;
        if(showEvent(event)){
            if(AlertPreferences.isLocalMotion(event)){String prefix="Person seen".equals(event.kind)?"ai51":"basic51";diagnostics().edit().putLong("motionDelivered",diagnostics().getLong("motionDelivered",0)+1).putLong(prefix+"Delivered",diagnostics().getLong(prefix+"Delivered",0)+1).putString(prefix+"Decision","Notification submitted").putString("motionDecision","Notification submitted").apply();}
            extras.record(event.kind,replacing?"Replaced previous alert":"Displayed or submitted");
            alertWindow.delivered(event.kind,event.arm,panel,now,options.durationMs());
            diagnostics().edit().putString("priorityDecision",(replacing?"Replaced active popup with ":"Displayed ")+event.kind+" ("+event.arm+", priority "+AlertWindow.priority(event.kind,event.arm)+"/4)").apply();
            long deliveryTime=System.currentTimeMillis();
            if("VintLens live detection".equals(source))diagnostics().edit().putLong("liveSampleToPopup54",Math.max(0,deliveryTime-event.time)).apply();
            diagnostics().edit().putString("eventSource",source).putString("eventLatency",EventTimestamp.display(event.time)+" → "+EventTimestamp.display(deliveryTime)
                +" · "+Math.max(0,(deliveryTime-event.time)/1000)+" seconds from event timestamp to notification submission")
                .putString("eventTiming","Event: "+EventTimestamp.display(event.time)+"\nPrevious successful history poll: "+EventTimestamp.display(previousSuccess)
                    +"\nEvent source: "+source+"\nDetecting/validating request began: "+EventTimestamp.display(requestedAt)+"\nEvent validated or history received: "+EventTimestamp.display(receivedAt)
                    +" · "+requestMs+" ms request\nEvent age on receipt: "+Math.max(0,(receivedAt-event.time)/1000)+" seconds"
                    +"\nReceipt to popup submission: "+Math.max(0,deliveryTime-receivedAt)+" ms").apply();
            diagnostics().edit().putString("autoViewState","Manual viewing only; camera opens when View live is selected").apply();
        }else{extras.record(event.kind,"No notification surface available");if(AlertPreferences.isLocalMotion(event))diagnostics().edit().putString("motionDecision","No notification surface available").apply();}
    }
    private boolean showEvent(VivintClient.Alert a){
        boolean test="test".equals(a.key);
        diagnostics().edit().putString("popupFocus","Not yet attached").putString("previewLookup","Not yet attempted").apply();
        if(!test)diagnostics().edit().putString("previewState","No preview started yet").putString("previewSource",options.previewMode()).apply();
        long duration=options.durationFor(test)*1000L;
        closePopup("Replaced by a new popup");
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
                    .setSmallIcon(R.drawable.ic_security).setContentTitle("VintLens: "+(AlertPreferences.isLocalMotion(a)?("Person seen".equals(a.kind)?"Local person detected":"Local motion detected"):a.kind))
                    .setContentText(a.camera+" · "+a.arm).setContentIntent(view)
                    .addAction(new Notification.Action.Builder(null,"View",view).build())
                    .addAction(new Notification.Action.Builder(null,"Dismiss",dismiss).build())
                    .setTimeoutAfter(duration).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE).build();
                if(nm().areNotificationsEnabled()){nm().notify(EVENT,n);posted=true;}
            }catch(RuntimeException e){error=" · "+e.getClass().getSimpleName();}
            if(!posted&&MainActivity.visible&&!test)toast=MainActivity.foregroundAlert(a.kind);
        }
        boolean delivered=overlayShown||posted||toast;
        if(delivered&&options.get("chime",false))playChime();
        if(delivered){
            activeAlert=a;popupShownAt=SystemClock.elapsedRealtime();popupDeadline=popupShownAt+duration;
            if(popupCountdown!=null){
                countdownTick=new Runnable(){public void run(){
                    if(activeAlert!=a||popupCountdown==null)return;
                    long seconds=Math.max(0,(popupDeadline-SystemClock.elapsedRealtime()+999L)/1000L);
                    popupCountdown.setText(String.format(Locale.US,"Closes in %d:%02d",seconds/60,seconds%60));
                    if(seconds>0)ui.postDelayed(this,1000L);
                }};countdownTick.run();
            }
            diagnostics().edit().putString("popupOpened",EventTimestamp.display(System.currentTimeMillis())+" · "+options.durationFor(test)+" seconds · "+(overlayShown?"overlay":posted?"system notification":"toast")).apply();
            expiry=()->{if(activeAlert!=null&&!"test".equals(activeAlert.key))extras.record(activeAlert.kind,"Timed out");closePopup("Configured timeout elapsed");if(worker==null)stopSelf();};
            ui.postDelayed(expiry,duration);
        }
        if(!test)diagnostics().edit().putString("delivery",overlayShown?"Overlay submitted":posted?"System notification submitted":toast?"In-app toast submitted":"No popup submitted; check TV permissions").apply();
        if(test)diagnostic((overlayShown?"Overlay window added":granted?"Overlay window failed":"Overlay permission not granted")
            +" · "+(overlayShown?"No duplicate system alert":posted?"System notification submitted":"System notification not submitted")+error
            +" · Timeout "+options.durationFor(test)+" seconds. TV firmware may hide a submitted window.");
        return delivered;
    }
    private boolean previewAuthorized(){
        if(!awake()||!vault.exists())return false;
        SharedPreferences security=getSharedPreferences("view_security",MODE_PRIVATE);
        long grant=vault.rememberedUntil(security.getString("mode","balanced"),security.getInt("hours",168));
        return grant>System.currentTimeMillis()&&!(security.getBoolean("sleep",false)&&!MainActivity.visible);
    }
    private void playChime(){
        try{
            if(tone!=null)tone.release();
            tone=new android.media.ToneGenerator(android.media.AudioManager.STREAM_MUSIC,35);
            tone.startTone(android.media.ToneGenerator.TONE_PROP_BEEP,180);
        }catch(RuntimeException ignored){}
    }
    private void startPreview(VivintClient.Alert event,org.videolan.libvlc.util.VLCVideoLayout layout,TextView state){
        final int generation=++previewGeneration;
        previewRequestedAt=SystemClock.elapsedRealtime();
        diagnostics().edit().putString("previewState","Looking up camera connection").apply();
        previewWorker.execute(()->{
            try{
                SessionVault.PreviewInventory result=vault.previewInventory();
                List<VivintClient.Camera> cameras=result.cameras;
                final boolean cacheHit=result.cached;
                VivintClient.Stream chosen=null;
                int matches=0;
                for(VivintClient.Camera camera:cameras){
                    if(!camera.name.equalsIgnoreCase(event.camera))continue;
                    if(!"test".equals(event.key)&&!AlertExtras.panel(camera.key).equals(AlertExtras.panel(event.key)))continue;
                    matches++;
                    VivintClient.Stream first=null;
                    for(VivintClient.Stream s:camera.streams){if(first==null)first=s;if(s.label.startsWith("SD")){first=s;break;}}
                    chosen=first;
                }
                final VivintClient.Stream stream=matches==1?chosen:null;
                ui.post(()->{
                    if(generation!=previewGeneration||overlay==null||!previewAuthorized())return;
                    previewCacheHit=cacheHit;
                    previewLookupMs=SystemClock.elapsedRealtime()-previewRequestedAt;
                    diagnostics().edit().putString("previewLookup",(cacheHit?"Memory cache hit":"Camera lookup (cache miss or queued refresh)")+" · "+previewLookupMs+" ms").apply();
                    if(stream==null){finishPreviewLoading();state.setText("Preview unavailable");diagnostics().edit().putString("previewState","No unique compatible stream").apply();return;}
                    try{
                        ArrayList<String> args=new ArrayList<>(Arrays.asList("--quiet","--network-caching="+(options.fastPreviewBuffer()?500:1000),"--no-video-title-show"));
                        previewVlc=new org.videolan.libvlc.LibVLC(this,args);
                        previewPlayer=new org.videolan.libvlc.MediaPlayer(previewVlc);
                        previewPlayer.attachViews(layout,null,false,true);
                        previewMedia=new org.videolan.libvlc.Media(previewVlc,android.net.Uri.parse(stream.address));
                        previewMedia.setHWDecoderEnabled(!options.softwarePreview(),false);
                        previewMedia.addOption(":rtsp-tcp");previewMedia.addOption(":rtsp-user="+stream.username);
                        previewMedia.addOption(":rtsp-pwd="+stream.password);previewMedia.addOption(":no-audio");
                        previewPlayer.setMedia(previewMedia);previewPlayer.setVolume(0);
                        previewPlayer.setEventListener(e->{
                            int type=e.type;
                            int count=type==org.videolan.libvlc.MediaPlayer.Event.Vout?e.getVoutCount():0;
                            ui.post(()->{
                                if(generation!=previewGeneration)return;
                                if(count>0){previewOutput=true;state.setText("Connecting video…");diagnostics().edit().putString("previewState","Video output reported; waiting for frames").apply();}
                                if(type==org.videolan.libvlc.MediaPlayer.Event.EncounteredError||type==org.videolan.libvlc.MediaPlayer.Event.EndReached){vault.invalidateCameraInventory();stopPreview();state.setText("Preview unavailable · Open camera to retry");diagnostics().edit().putString("previewState","Player ended or reported error").apply();}
                            });
                        });
                        previewOutput=false;previewReadySince=0;lastPreviewFrames=0;lastPreviewFrameAt=0;autoOpenRequested=false;previewFallbackReported=false;
                        previewPlayerAt=SystemClock.elapsedRealtime();
                        diagnostics().edit().putString("previewState","Connecting using TextureView · "+(options.softwarePreview()?"software":"hardware")+" decoder · "+(options.fastPreviewBuffer()?500:1000)+" ms buffer").apply();
                        previewPlayer.play();
                        previewTimeout=()->{
                            if(generation==previewGeneration&&!previewOutput){
                                stopPreview();state.setText("Preview unavailable · Open camera to retry");
                                diagnostics().edit().putString("previewState","Video output startup timed out").apply();
                            }
                        };
                        ui.postDelayed(previewTimeout,20000L);
                        previewGuard=new Runnable(){public void run(){
                            if(generation!=previewGeneration)return;
                            if(!previewAuthorized()||!options.previewEnabled()||MainActivity.visible){stopPreview();state.setText("Preview hidden for privacy or performance");diagnostics().edit().putString("previewState","Stopped for privacy or foreground app performance").apply();return;}
                            updatePreviewProgress(event,state);
                            ui.postDelayed(this,1000);
                        }};
                        ui.postDelayed(previewGuard,1000);
                    }catch(RuntimeException|LinkageError e){stopPreview();state.setText("Preview unavailable");}
                });
            }catch(Exception e){ui.post(()->{if(generation==previewGeneration){finishPreviewLoading();state.setText("Preview unavailable");diagnostics().edit().putString("previewState","Camera discovery failed").apply();}});}
        });
    }
    private void startHistoricalPreview(VivintClient.Alert event,org.videolan.libvlc.util.VLCVideoLayout layout,TextView state){
        if(event.history==null){
            if(options.preferRecording()){diagnostics().edit().putString("previewSource","Live fallback · event history pending").apply();startPreview(event,layout,state);}
            else{finishPreviewLoading();state.setText("Event snapshot not yet available");}
            return;
        }
        if(!options.preferRecording()){startHistoricalSnapshot(event,layout,state,false);return;}
        final int generation=++previewGeneration;
        final long startedAt=SystemClock.elapsedRealtime();
        final String session=vault.sessionMarker();
        state.setText("Connecting to recorded event…");
        installHistoricalGuard(generation,state,options.previewMode());
        previewWorker.execute(()->{
            try{
                String url=RecordingLoader.link(vault,event.history,()->historicalActive(generation,session),
                    message->ui.post(()->{if(generation==previewGeneration)state.setText(message);}),line->{});
                ui.post(()->{
                    if(!historicalActive(generation,session)||overlay==null||!previewAuthorized()||MainActivity.visible)return;
                    startRecordedStream(event,layout,state,url,generation,session,startedAt);
                });
            }catch(Exception e){
                ui.post(()->{
                    if(!historicalActive(generation,session)||overlay==null||!previewAuthorized()||MainActivity.visible)return;
                    diagnostics().edit().putString("previewState",RecordingLoader.safeError(e)).apply();
                    startHistoricalSnapshot(event,layout,state,true);
                });
            }
        });
    }
    private boolean historicalActive(int generation,String session){
        return generation==previewGeneration&&!session.isEmpty()&&session.equals(vault.sessionMarker())&&awake()&&!MainActivity.visible;
    }
    private void installHistoricalGuard(int generation,TextView state,String mode){
        if(historicalGuard!=null)ui.removeCallbacks(historicalGuard);
        historicalGuard=new Runnable(){public void run(){
            if(generation!=previewGeneration)return;
            if(!previewAuthorized()||MainActivity.visible||!mode.equals(options.previewMode())){stopPreview();state.setText("Preview hidden for privacy or performance");return;}
            ui.postDelayed(this,1000L);
        }};
        ui.postDelayed(historicalGuard,1000L);
    }
    @androidx.media3.common.util.UnstableApi
    private void startRecordedStream(VivintClient.Alert event,org.videolan.libvlc.util.VLCVideoLayout layout,TextView state,String url,int generation,String session,long began){
        try{
            if(popupStreamFrame==null||popupTexture==null)throw new IllegalStateException("Preview surface unavailable");
            layout.setVisibility(View.INVISIBLE);popupStreamFrame.setVisibility(View.VISIBLE);
            androidx.media3.exoplayer.ExoPlayer player=ProgressiveClip.create(this,true);
            popupStream=player;player.setVideoTextureView(popupTexture);previewOutput=false;
            player.addListener(new androidx.media3.common.Player.Listener(){
                @Override public void onVideoSizeChanged(androidx.media3.common.VideoSize size){
                    if(player!=popupStream||generation!=previewGeneration||size.height<=0)return;
                    popupStreamFrame.setAspectRatio(size.width*size.pixelWidthHeightRatio/size.height);
                }
                @Override public void onRenderedFirstFrame(){
                    if(player!=popupStream||generation!=previewGeneration||previewOutput)return;
                    previewOutput=true;finishPreviewLoading();state.setText("Recorded event · Muted");
                    diagnostics().edit().putString("previewSource","Progressive recorded preview").putString("previewState","First frame · "+(SystemClock.elapsedRealtime()-began)+" ms").apply();
                }
                @Override public void onPlaybackStateChanged(int value){
                    if(player!=popupStream||generation!=previewGeneration)return;
                    if(value==androidx.media3.common.Player.STATE_ENDED){finishPreviewLoading();state.setText("Recording ended · View live or dismiss");}
                }
                @Override public void onPlayerError(androidx.media3.common.PlaybackException error){
                    if(player!=popupStream||generation!=previewGeneration)return;
                    diagnostics().edit().putString("previewState","Recorded preview failed: "+error.getErrorCodeName()).apply();
                    ui.post(()->{if(player==popupStream&&historicalActive(generation,session))startHistoricalSnapshot(event,layout,state,true);});
                }
            });
            ProgressiveClip.setSource(player,url);player.prepare();player.play();
            previewTimeout=()->{
                if(player==popupStream&&generation==previewGeneration&&!previewOutput)startHistoricalSnapshot(event,layout,state,true);
            };
            ui.postDelayed(previewTimeout,12000L);
            // Preview only: release the decoder and stop network reads after a short excerpt.
            previewGuard=new Runnable(){public void run(){
                if(player!=popupStream||generation!=previewGeneration)return;
                if(player.getCurrentPosition()>=15000L||player.getPlaybackState()==androidx.media3.common.Player.STATE_ENDED){
                    startHistoricalSnapshot(event,layout,state,false);return;
                }
                ui.postDelayed(this,250L);
            }};
            ui.postDelayed(previewGuard,250L);
        }catch(RuntimeException|LinkageError e){startHistoricalSnapshot(event,layout,state,true);}
    }
    private void startHistoricalSnapshot(VivintClient.Alert event,org.videolan.libvlc.util.VLCVideoLayout layout,TextView state,boolean liveFallback){
        stopPreview();
        final int generation=++previewGeneration;
        final String session=vault.sessionMarker();
        final long began=SystemClock.elapsedRealtime();
        layout.setVisibility(View.VISIBLE);
        state.setText("Loading event snapshot…");
        if(previewLoading!=null)previewLoading.setVisibility(View.VISIBLE);
        installHistoricalGuard(generation,state,options.previewMode());
        previewWorker.execute(()->{
            android.graphics.Bitmap snapshot=null;boolean authorized=false;
            try{
                if(historicalActive(generation,session))authorized=vault.use(c->c.recordingCameraAllowed(event.history));
                if(authorized&&historicalActive(generation,session)&&EventClip.thumbnailUrl(event.history.storageProvider,event.history.thumbnail)!=null)
                    snapshot=RecordingLoader.thumbnail(event.history,()->historicalActive(generation,session));
            }catch(Exception ignored){}
            final android.graphics.Bitmap image=snapshot;final boolean allowed=authorized;
            ui.post(()->{
                if(!historicalActive(generation,session)||overlay==null||!previewAuthorized()||MainActivity.visible){
                    if(image!=null)image.recycle();return;
                }
                if(image!=null&&popupImage!=null){
                    popupImage.setImageBitmap(image);popupImage.setVisibility(View.VISIBLE);finishPreviewLoading();
                    state.setText(options.preferRecording()?"Event snapshot · Recorded preview ended or unavailable":"Event snapshot");
                    diagnostics().edit().putString("previewSource","Event snapshot").putString("previewState","Snapshot loaded · "+(SystemClock.elapsedRealtime()-began)+" ms").apply();
                }else if(liveFallback&&allowed){
                    if(historicalGuard!=null){ui.removeCallbacks(historicalGuard);historicalGuard=null;}
                    diagnostics().edit().putString("previewSource","Live fallback · historical media unavailable").apply();
                    startPreview(event,layout,state);
                }else{finishPreviewLoading();state.setText("Event preview unavailable · View live");}
            });
        });
    }
    private long displayedPreviewFrames(){
        if(previewMedia==null)return -1;
        try{
            Object stats=previewMedia.getClass().getMethod("getStats").invoke(previewMedia);
            if(stats==null)return 0;
            return ((Number)stats.getClass().getField("displayedPictures").get(stats)).longValue();
        }catch(Exception|LinkageError e){return -1;}
    }
    private void updatePreviewProgress(VivintClient.Alert event,TextView state){
        if(activeAlert!=event||overlay==null||autoOpenRequested)return;
        long now=SystemClock.elapsedRealtime(),frames=displayedPreviewFrames();
        if(frames>lastPreviewFrames&&frames>0){
            lastPreviewFrames=frames;lastPreviewFrameAt=now;
            if(previewReadySince==0){
                previewReadySince=now;
                finishPreviewLoading();
                diagnostics().edit().putString("previewState","Displayed-picture counter advancing · total "+(now-previewRequestedAt)+" ms · player "+(now-previewPlayerAt)+" ms").apply();
            }
        }
        if(frames>=0&&previewReadySince>0&&now-lastPreviewFrameAt>4000L){
            previewReadySince=0;
            state.setText("Preview buffering…");
        }
        if(previewReadySince>0){finishPreviewLoading();state.setText("Live preview · Muted");}
        else if(previewOutput&&now-previewPlayerAt>=10000L){
            finishPreviewLoading();state.setText("Preview connected · Muted");
            if(!previewFallbackReported){previewFallbackReported=true;diagnostics().edit().putString("previewState","Video output reported; displayed frames not confirmed · "+(now-previewRequestedAt)+" ms").apply();}
        }
    }

    private void finishPreviewLoading(){if(previewLoading!=null)previewLoading.setVisibility(View.GONE);}
    private void stopPreview(){
        previewGeneration++;
        finishPreviewLoading();
        if(popupStream!=null){androidx.media3.exoplayer.ExoPlayer old=popupStream;popupStream=null;try{old.release();}catch(RuntimeException ignored){}}
        if(popupStreamFrame!=null)popupStreamFrame.setVisibility(View.GONE);
        if(historicalGuard!=null){ui.removeCallbacks(historicalGuard);historicalGuard=null;}
        if(popupImage!=null){popupImage.setImageDrawable(null);popupImage.setVisibility(View.GONE);}
        previewReadySince=0;lastPreviewFrames=0;lastPreviewFrameAt=0;
        if(previewTimeout!=null){ui.removeCallbacks(previewTimeout);previewTimeout=null;}
        if(previewGuard!=null){ui.removeCallbacks(previewGuard);previewGuard=null;}
        if(previewPlayer!=null){
            try{previewPlayer.setEventListener(null);previewPlayer.stop();}catch(RuntimeException ignored){}
            try{previewPlayer.detachViews();previewPlayer.release();}catch(RuntimeException ignored){}
            previewPlayer=null;
        }
        if(previewMedia!=null){try{previewMedia.release();}catch(RuntimeException ignored){}previewMedia=null;}
        if(previewVlc!=null){try{previewVlc.release();}catch(RuntimeException ignored){}previewVlc=null;}
        if(popupClip!=null){LocalEventPreview.deleteClip(popupClip);popupClip=null;}
        if(localReplay!=null)localReplay.setVisibility(View.GONE);
        localReplay=null;localClipStatus=null;localFirstFrame=false;
        cancelLocalPreparationTimeout();localClipHandoff.cancelRequest();
        if(localPopupBitmap!=null){localPopupBitmap.recycle();localPopupBitmap=null;}
    }
    private boolean localImageAllowed(VivintClient.Alert event,String marker){
        return running&&!MainActivity.visible&&previewAuthorized()&&!options.get("lowMemory",false)&&!marker.isEmpty()&&marker.equals(vault.sessionMarker())&&options.localMotionMatches(event,marker)&&!"Text only".equals(options.localPreviewMode());
    }
    private void attachLocalPreview(LinearLayout box,VivintClient.Alert event,int width){
        LocalEventPreview captured=pendingLocalPreview;
        if(captured==null||!captured.key.equals(event.key)||!localImageAllowed(event,captured.session))return;
        int h=Math.min((width-dp(20))*9/16,Math.round(getResources().getDisplayMetrics().heightPixels*0.23f));
        FrameLayout frame=new FrameLayout(this);frame.setBackgroundColor(Color.BLACK);frame.setFocusable(false);
        localPopupBitmap=android.graphics.Bitmap.createBitmap(captured.pixels,LocalMotionMonitor.WIDTH,LocalMotionMonitor.HEIGHT,android.graphics.Bitmap.Config.ARGB_8888);
        popupImage=new ImageView(this);popupImage.setScaleType(ImageView.ScaleType.FIT_CENTER);popupImage.setImageBitmap(localPopupBitmap);
        boolean deferred=captured.status.startsWith("Preparing recent recording");
        if("Recorded video".equals(options.localPreviewMode())&&(captured.clip!=null||deferred)){
            popupStreamFrame=new androidx.media3.ui.AspectRatioFrameLayout(this);popupStreamFrame.setAspectRatio(16f/9f);popupStreamFrame.setFocusable(false);popupStreamFrame.setVisibility(View.INVISIBLE);
            popupTexture=new TextureView(this);popupTexture.setFocusable(false);popupStreamFrame.addView(popupTexture,new FrameLayout.LayoutParams(-1,-1));frame.addView(popupStreamFrame,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
            popupClip=captured.detachClip();
        }
        frame.addView(popupImage,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));box.addView(frame,new LinearLayout.LayoutParams(-1,h));
        TextView caption=new TextView(this);caption.setText("Detection frame · "+EventTimestamp.display(event.time));caption.setTextColor(Color.WHITE);caption.setTextSize(11);box.addView(caption);
        localClipStatus=new TextView(this);localClipStatus.setTextColor(0xffa8bdd0);localClipStatus.setTextSize(11);localClipStatus.setMaxLines(2);box.addView(localClipStatus);
        localStatus(captured.status);
        if((popupClip!=null||deferred)&&!options.get("passivePopup",false)){
            localReplay=popupButton("Replay recording",false);localReplay.setVisibility(View.GONE);
            localReplay.setOnClickListener(v->{if(overlay!=null&&localImageAllowed(event,captured.session)&&popupStream==null)playLocalClip(event,captured.session,previewGeneration);});
            box.addView(localReplay,new LinearLayout.LayoutParams(-1,dp(36)));
        }
    }
    private void localStatus(String message){
        if(localClipStatus!=null)localClipStatus.setText(message);
        diagnostics().edit().putString("localPreview53Status",message).putString("previewState",message).apply();
    }
    @androidx.media3.common.util.UnstableApi
    private void startLocalPreview(VivintClient.Alert event){
        LocalEventPreview captured=pendingLocalPreview;if(captured==null)return;
        final String marker=captured.session;final int generation=++previewGeneration;
        if(!localImageAllowed(event,marker)){stopPreview();return;}
        historicalGuard=new Runnable(){public void run(){
            if(generation!=previewGeneration)return;
            if(!localImageAllowed(event,marker)){stopPreview();return;}ui.postDelayed(this,500L);
        }};ui.postDelayed(historicalGuard,500L);
        diagnostics().edit().putString("previewSource","Local detection frame").apply();
        if(popupClip==null||popupTexture==null){
            if(captured.status.startsWith("Preparing recent recording")){
                if(popupTexture==null||!localClipHandoff.request(event.key)){
                    localStatus("Recording handoff unavailable · Snapshot shown");
                    diagnostics().edit().putString("liveClipStage55","Popup handoff unavailable").apply();return;
                }
                diagnostics().edit().putString("liveClipStage55","Popup accepted recording request").apply();
                localPreparationTimeout=()->{
                    if(generation==previewGeneration)failDeferredLocalClip(event.key,"Recording preparation timed out · Snapshot shown");
                };
                ui.postDelayed(localPreparationTimeout,10000L);
            }
            localStatus(captured.status);return;
        }
        ui.post(()->{if(generation==previewGeneration&&overlay!=null&&localImageAllowed(event,marker))playLocalClip(event,marker,generation);});
    }
    private void cancelLocalPreparationTimeout(){if(localPreparationTimeout!=null){ui.removeCallbacks(localPreparationTimeout);localPreparationTimeout=null;}}
    private void failDeferredLocalClip(String key,String reason){
        VivintClient.Alert event=activeAlert;
        if(event==null||!event.key.equals(key)||!localClipHandoff.complete(key))return;
        cancelLocalPreparationTimeout();
        if(!localImageAllowed(event,vault.sessionMarker())){stopPreview();return;}
        localStatus(reason);
        diagnostics().edit().putString("liveClipStage55",reason).apply();
    }
    private void applyDeferredLocalClip(LocalEventPreview ready){
        try{
            VivintClient.Alert event=activeAlert;
            if(event==null||!event.key.equals(ready.key)||!localClipHandoff.requested(ready.key)||overlay==null||popupImage==null)return;
            if(!localImageAllowed(event,ready.session)||!"Recorded video".equals(options.localPreviewMode())){stopPreview();return;}
            if(!localClipHandoff.complete(ready.key))return;
            cancelLocalPreparationTimeout();localStatus(ready.status);
            if(ready.clip==null)return;
            if(popupTexture==null){localStatus("Recording surface unavailable · Snapshot shown");return;}
            if(popupClip!=null)LocalEventPreview.deleteClip(popupClip);
            popupClip=ready.detachClip();playLocalClip(event,ready.session,previewGeneration);
        }finally{ready.close();}
    }
    @androidx.media3.common.util.UnstableApi
    private void playLocalClip(VivintClient.Alert event,String marker,int generation){
        playLocalClip(event,marker,generation,false);
    }
    @androidx.media3.common.util.UnstableApi
    private void playLocalClip(VivintClient.Alert event,String marker,int generation,boolean softwareRetry){
        if(popupClip==null||popupTexture==null||popupStream!=null||generation!=previewGeneration)return;
        try{
            localFirstFrame=false;if(localReplay!=null)localReplay.setVisibility(View.GONE);
            final long began=SystemClock.elapsedRealtime();
            diagnostics().edit().putString("livePlaybackStage55","Loading local HLS recording").putLong("liveClipFirstFrame55",0).apply();
            localStatus(softwareRetry?"Retrying recording with software decoder…":"Loading recorded event…");
            androidx.media3.exoplayer.ExoPlayer player=ProgressiveClip.create(this,true,softwareRetry);popupStream=player;
            popupStreamFrame.setVisibility(View.VISIBLE);player.setVideoTextureView(popupTexture);
            player.addListener(new androidx.media3.common.Player.Listener(){
                @Override public void onRenderedFirstFrame(){
                    if(player==popupStream&&generation==previewGeneration&&localImageAllowed(event,marker)){
                        if(!localFirstFrame)diagnostics().edit().putLong("liveClipFirstFrame55",SystemClock.elapsedRealtime()-began).putString("livePlaybackStage55","First video frame rendered").apply();
                        localFirstFrame=true;popupImage.setVisibility(View.INVISIBLE);
                        diagnostics().edit().putString("previewSource","Local recorded event").apply();localStatus("Playing recording · Muted");
                    }
                }
                @Override public void onPlaybackStateChanged(int state){if(state==androidx.media3.common.Player.STATE_ENDED)ui.post(()->finishLocalVideo(player,generation,localFirstFrame?"Recording ended":"No video frame decoded"));}
                @Override public void onPlayerError(androidx.media3.common.PlaybackException e){ui.post(()->{
                    if(player!=popupStream||generation!=previewGeneration)return;
                    boolean retry=!softwareRetry
                        &&e.errorCode==androidx.media3.common.PlaybackException.ERROR_CODE_DECODING_FAILED
                        &&overlay!=null&&localImageAllowed(event,marker);
                    finishLocalVideo(player,generation,"Video failed: "+e.getErrorCodeName());
                    if(retry)playLocalClip(event,marker,generation,true);
                });}
            });
            androidx.media3.common.MediaItem item=new androidx.media3.common.MediaItem.Builder().setUri(android.net.Uri.fromFile(popupClip)).setMimeType(androidx.media3.common.MimeTypes.APPLICATION_M3U8).build();
            player.setMediaSource(new androidx.media3.exoplayer.hls.HlsMediaSource.Factory(new androidx.media3.datasource.DefaultDataSource.Factory(this)).createMediaSource(item));
            player.prepare();player.play();
            previewTimeout=()->finishLocalVideo(player,generation,localFirstFrame?"Recording preview timed out":"Video did not start");ui.postDelayed(previewTimeout,20000L);
        }catch(RuntimeException|LinkageError e){finishLocalVideo(popupStream,generation,"Video unavailable: "+e.getClass().getSimpleName());}
    }
    private void finishLocalVideo(androidx.media3.exoplayer.ExoPlayer player,int generation,String reason){
        if(generation!=previewGeneration||player!=popupStream)return;
        popupStream=null;if(player!=null)try{player.release();}catch(RuntimeException ignored){}
        if(popupStreamFrame!=null)popupStreamFrame.setVisibility(View.GONE);
        if(popupImage!=null)popupImage.setVisibility(View.VISIBLE);
        if(localReplay!=null&&popupClip!=null)localReplay.setVisibility(View.VISIBLE);
        if(previewTimeout!=null){ui.removeCallbacks(previewTimeout);previewTimeout=null;}
        diagnostics().edit().putString("livePlaybackStage55",reason).apply();
        localStatus(reason+" · Snapshot shown");
    }
        private int popupWidth(){
        float fraction="Small".equals(options.size())?0.20f:"Large".equals(options.size())?0.32f:0.26f;
        int screen=getResources().getDisplayMetrics().widthPixels;
        return Math.min(dp(400),Math.max(dp(160),Math.round(screen*fraction)));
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
                private boolean backDown;
                private long attachedAt;
                @Override protected void onAttachedToWindow(){
                    super.onAttachedToWindow();attachedAt=SystemClock.elapsedRealtime();
                }
                @Override public void onWindowFocusChanged(boolean hasFocus){
                    super.onWindowFocusChanged(hasFocus);
                    if(!hasFocus)backDown=false;
                    diagnostics().edit().putString("popupFocus",(hasFocus?"Popup has remote focus":"Popup has no remote focus")+" · "+EventTimestamp.display(System.currentTimeMillis())).apply();
                }
                @Override protected void onWindowVisibilityChanged(int visibility){
                    super.onWindowVisibilityChanged(visibility);
                    if(overlay==this||overlay==null)diagnostics().edit().putString("windowVisibility",
                        (visibility==View.VISIBLE?"Window reports visible":visibility==View.INVISIBLE?"Window reports invisible":"Window reports gone")+" · "+EventTimestamp.display(System.currentTimeMillis())).apply();
                }
                @Override public boolean dispatchKeyEvent(KeyEvent e){
                    if(e.getKeyCode()==KeyEvent.KEYCODE_BACK){
                        if(e.getAction()==KeyEvent.ACTION_DOWN&&e.getRepeatCount()==0)backDown=SystemClock.elapsedRealtime()-attachedAt>=500;
                        if(e.getAction()==KeyEvent.ACTION_UP){boolean deliberate=backDown&&!e.isCanceled();backDown=false;if(deliberate)dismissPopup("Remote Back button");}
                        return true;
                    }
                    return super.dispatchKeyEvent(e);
                }
            };
            box.setOrientation(LinearLayout.VERTICAL);box.setPadding(dp(10),dp(8),dp(10),dp(8));box.setClipChildren(true);box.setClipToPadding(true);
            int width=popupWidth();
            GradientDrawable bg=new GradientDrawable();bg.setColor(0xff172130);bg.setCornerRadius(dp(12));bg.setStroke(dp(1),0xff6e899e);box.setBackground(bg);
            LinearLayout header=new LinearLayout(this);header.setGravity(Gravity.CENTER_VERTICAL);
            TextView heading=new TextView(this);heading.setText("VintLens");heading.setTextColor(0xff9edcff);heading.setTextSize(13);header.addView(heading,new LinearLayout.LayoutParams(0,-2,1));
            popupCountdown=new TextView(this);popupCountdown.setTextColor(0xffa8bdd0);popupCountdown.setTextSize(11);header.addView(popupCountdown);box.addView(header);
            TextView detail=new TextView(this);detail.setText((AlertPreferences.isLocalMotion(a)?("Person seen".equals(a.kind)?"Local person detected":"Local motion detected"):a.kind)+"\n"+a.camera+" · "+a.arm);detail.setTextColor(Color.WHITE);detail.setTextSize(14);detail.setMaxLines(3);box.addView(detail);
            boolean interactive=!options.get("passivePopup",false)||("test".equals(a.key)&&MainActivity.visible);
            org.videolan.libvlc.util.VLCVideoLayout preview=null;
            TextView previewStatus=null;
            if(!AlertPreferences.isLocalMotion(a)&&options.previewEnabled()&&previewAuthorized()&&!MainActivity.visible&&!options.get("lowMemory",false)){
                preview=new org.videolan.libvlc.util.VLCVideoLayout(this);
                preview.setFocusable(false);
                int previewHeight=Math.min((width-dp(20))*9/16,Math.round(getResources().getDisplayMetrics().heightPixels*0.23f));
                FrameLayout frame=new FrameLayout(this){
                    @Override protected void onMeasure(int w,int h){super.onMeasure(w,View.MeasureSpec.makeMeasureSpec(previewHeight,View.MeasureSpec.EXACTLY));}
                };
                frame.setClipChildren(true);frame.setClipToPadding(true);frame.setBackgroundColor(Color.BLACK);
                frame.addView(preview,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
                popupStreamFrame=new androidx.media3.ui.AspectRatioFrameLayout(this);popupStreamFrame.setVisibility(View.GONE);popupStreamFrame.setAspectRatio(16f/9f);popupStreamFrame.setFocusable(false);
                popupTexture=new TextureView(this);popupTexture.setFocusable(false);popupStreamFrame.addView(popupTexture,new FrameLayout.LayoutParams(-1,-1));frame.addView(popupStreamFrame,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
                popupImage=new ImageView(this);popupImage.setScaleType(ImageView.ScaleType.FIT_CENTER);popupImage.setVisibility(View.GONE);frame.addView(popupImage,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
                previewLoading=new ProgressBar(this);previewLoading.setIndeterminate(true);previewLoading.setFocusable(false);
                frame.addView(previewLoading,new FrameLayout.LayoutParams(dp(30),dp(30),Gravity.CENTER));
                box.addView(frame,new LinearLayout.LayoutParams(-1,previewHeight));
                previewStatus=new TextView(this);previewStatus.setText("Connecting to camera…");previewStatus.setTextColor(Color.WHITE);previewStatus.setTextSize(11);previewStatus.setMaxLines(2);box.addView(previewStatus);
            }
            if(AlertPreferences.isLocalMotion(a))attachLocalPreview(box,a,width);
            LinearLayout actions=new LinearLayout(this);
            Button no=popupButton("Dismiss",false);no.setOnClickListener(v->dismissPopup("Dismiss button"));
            Button yes=popupButton("View live",true);yes.setOnClickListener(v->{
                dismissPopup("View live button");
                try{open(a.camera).send();}catch(PendingIntent.CanceledException ignored){}
            });
            LinearLayout.LayoutParams noParams=new LinearLayout.LayoutParams(0,dp(44),1);noParams.setMargins(0,dp(10),dp(5),0);
            LinearLayout.LayoutParams yesParams=new LinearLayout.LayoutParams(0,dp(44),1);yesParams.setMargins(dp(5),dp(10),0,0);
            actions.addView(no,noParams);actions.addView(yes,yesParams);
            if(interactive)box.addView(actions);

            int flags=WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL|WindowManager.LayoutParams.FLAG_SECURE|WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED;
            if(!interactive)flags|=WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE|WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
            WindowManager.LayoutParams p=new WindowManager.LayoutParams(width,WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,flags,PixelFormat.TRANSLUCENT);
            String position=options.position();
            p.gravity=(position.startsWith("Bottom")?Gravity.BOTTOM:Gravity.TOP)|(position.endsWith("left")?Gravity.LEFT:Gravity.RIGHT);p.x=dp(24);p.y=dp(24);
            windows.addView(box,p);overlay=box;if(interactive)no.requestFocus();
            if(AlertPreferences.isLocalMotion(a)&&popupImage!=null)startLocalPreview(a);
            if(preview!=null){
                if(!"test".equals(a.key)&&!AlertTiming.LIVE.equals(options.previewMode()))startHistoricalPreview(a,preview,previewStatus);
                else startPreview(a,preview,previewStatus);
            }
            return true;
        }catch(RuntimeException e){diagnostics().edit().putString("windowVisibility","Overlay creation failed: "+e.getClass().getSimpleName()).apply();hideOverlay();return false;}
    }
    private void dismissPopup(){dismissPopup("System notification dismiss");}
    private void dismissPopup(String reason){
        if(pendingTest!=null){ui.removeCallbacks(pendingTest);pendingTest=null;}
        if(activeAlert!=null&&!"test".equals(activeAlert.key))extras.record(activeAlert.kind,reason);
        closePopup(reason);if(worker==null)stopSelf();
    }
    private void closePopup(String reason){
        if(activeAlert!=null)diagnostics().edit().putString("popupClosed",reason+" · after "+Math.max(0,(SystemClock.elapsedRealtime()-popupShownAt)/1000)+" seconds · "+EventTimestamp.display(System.currentTimeMillis())).apply();
        clearPopup();
    }
    private void clearPopup(){hideOverlay();nm().cancel(EVENT);activeAlert=null;}
    private void hideOverlay(){
        if(countdownTick!=null){ui.removeCallbacks(countdownTick);countdownTick=null;}
        popupCountdown=null;
        stopPreview();previewLoading=null;popupImage=null;popupTexture=null;popupStreamFrame=null;
        if(expiry!=null){ui.removeCallbacks(expiry);expiry=null;}
        if(overlay!=null){try{windows.removeView(overlay);}catch(RuntimeException ignored){}overlay=null;}
    }
    @Override public void onDestroy(){
        running=false;monitoring=false;stopRealtime();
        if(worker!=null){worker.shutdownNow();worker=null;}
        if(motionWorker!=null){LocalMotionMonitor old=localMotion;localMotion=null;motionWorker.execute(()->{if(old!=null)old.close();});motionWorker.shutdown();motionWorker=null;}
        closePopup("Monitoring service stopped");pendingTest=null;previewWorker.shutdownNow();if(tone!=null){try{tone.release();}catch(RuntimeException ignored){}tone=null;}ui.removeCallbacksAndMessages(null);
        if(preferenceListener!=null)options.prefs.unregisterOnSharedPreferenceChangeListener(preferenceListener);
        if(screenReceiver!=null)try{unregisterReceiver(screenReceiver);}catch(RuntimeException ignored){}
        nm().cancel(EVENT);stopForeground(true);super.onDestroy();
    }
    @Override public IBinder onBind(Intent i){return null;}
}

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

public final class AlertService extends AlertPopup {
    void diagnostic(String result){
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("test",result).apply();
    }
    SharedPreferences diagnostics(){return getSharedPreferences("alert_diagnostics",MODE_PRIVATE);}
    NotificationManager nm(){return getSystemService(NotificationManager.class);}
    PendingIntent open(String camera){return open(camera,30000L);}
    PendingIntent open(String camera,long lifetime){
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
            if(activeAlert!=null&&!isTest(activeAlert)&&(!options.enabled()||!options.matches(activeAlert)))closePopup("Notification preferences changed");
            if(AlertPreferences.isLocalMotion(activeAlert)){if("previewMode".equals(key)||"localPreview".equals(key)||!options.localMotionMatches(activeAlert,vault.sessionMarker()))closePopup("Local alert preferences changed");}
            else if(!options.previewEnabled()||"previewMode".equals(key))stopPreview();
            if(("dnd".equals(key)||"snoozeUntil".equals(key))&&running)updateRunningStatus();
            refreshRealtime();
        });
        options.prefs.registerOnSharedPreferenceChangeListener(preferenceListener);
    }
    String runningStatusLabel(){
        long until=options.snoozeUntil();
        if(until>System.currentTimeMillis())return "Alerts snoozed until "+android.text.format.DateFormat.format("h:mm a",until);
        if(options.get("dnd",false))return "Do not disturb";
        return "Monitoring selected camera events";
    }
    void updateRunningStatus(){
        try{nm().notify(RUNNING,status(runningStatusLabel()));}catch(RuntimeException ignored){}
    }
    Notification status(String label){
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
        try{startForeground(RUNNING,status(options.enabled()?runningStatusLabel():"Testing notification"));}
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
            String cameraKey=i.getStringExtra("cameraKey");
            if(pendingTest!=null){ui.removeCallbacks(pendingTest);pendingTest=null;}
            if(i.getBooleanExtra("delayed",false)){
                diagnostic("Test scheduled in 15 seconds; switch to YouTube now.");
                pendingTest=()->{pendingTest=null;runTest(camera,cameraKey);};
                ui.postDelayed(pendingTest,15000L);
            }else runTest(camera,cameraKey);
        }
        return options.enabled()?START_STICKY:START_NOT_STICKY;
    }
    String motionBlock(){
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
    void checkLocalMotion(){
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
    void runTest(String camera,String cameraKey){
        if(camera==null)diagnostic("No test camera supplied.");
        else if(!awake()||!vault.exists())diagnostic("TV or session is unavailable.");
        else if(activeAlert!=null&&!isTest(activeAlert))diagnostic("A real alert is already showing. Dismiss it before testing.");
        else showEvent(new VivintClient.Alert(cameraKey!=null&&!cameraKey.isEmpty()?"test:"+cameraKey:"test",camera,"Test notification","Demo",System.currentTimeMillis()));
        if(activeAlert==null&&worker==null)stopSelf();
    }
    boolean awake(){
        PowerManager power=getSystemService(PowerManager.class);
        KeyguardManager keyguard=getSystemService(KeyguardManager.class);
        return power!=null&&power.isInteractive()&&(keyguard==null||!keyguard.isKeyguardLocked());
    }
    void refreshRealtime(){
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
                previewWorker.execute(()->{try{vault.previewInventory();}catch(Exception ignored){}});
            }
        });
        realtime=source;diagnostics().edit().putString("realtimeState","Starting subscription").apply();source.start();
    }
    void stopRealtime(){cameraHintAt.set(0);RealtimeSubscriber source=realtime;realtime=null;if(source!=null)source.close();
        if(options!=null)diagnostics().edit().putString("realtimeState",options.realtime()?"Paused; history fallback":"Disabled; history polling").apply();}
    void queueDing(RealtimeSubscriber source,RealtimeSubscriber.Config config,String session,RealtimeSubscriber.Ding ding){
        ScheduledExecutorService executor=worker;
        if(source!=realtime||!running||executor==null||!validatingDing.compareAndSet(false,true))return;
        try{executor.execute(()->{
            try{
                long now=SystemClock.elapsedRealtime();
                if(source!=realtime||!running||!options.realtime()||!awake()||now<nextPollAllowed||now-lastDingCheck<5000L||!RealtimeSubscriber.fresh(ding.time,System.currentTimeMillis())||!session.equals(vault.sessionMarker()))return;
                lastDingCheck=now;
                previewWorker.execute(()->{try{vault.previewInventory();}catch(Exception ignored){}});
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
    boolean crossDuplicate(VivintClient.Alert a,boolean push){
        if(!"Doorbell pressed".equals(a.kind))return false;
        String key=AlertExtras.hash(AlertExtras.panel(a.key)+":"+a.camera.toLowerCase(Locale.ROOT));
        Map<String,Long> own=push?recentPushDoorbells:recentHistoryDoorbells,other=push?recentHistoryDoorbells:recentPushDoorbells;
        long now=System.currentTimeMillis();own.entrySet().removeIf(e->now-e.getValue()>600000L);other.entrySet().removeIf(e->now-e.getValue()>600000L);
        Long previous=other.get(key);boolean duplicate=previous!=null&&RealtimeSubscriber.crossSourceDuplicate(previous,a.time);
        if(!duplicate)own.put(key,a.time);return duplicate;
    }
    /** Once a day during the last three days of the 30-day session: "Sign in again within N days". */
    void renewReminder(){
        int days=SecurityPolicy.renewDaysLeft(vault.sessionEnd(),System.currentTimeMillis());
        if(days==0)return;
        SharedPreferences notice=getSharedPreferences("renewal_notice",MODE_PRIVATE);
        long now=System.currentTimeMillis();
        if(Math.abs(now-notice.getLong("shownAt",0))<20L*60*60*1000)return;
        notice.edit().putLong("shownAt",now).apply();
        String text="Sign in again within "+days+" day"+(days==1?"":"s")+" to keep notifications. Open VintLens › Settings › Account › Renew.";
        Notification n=new Notification.Builder(this,ALERT_CHANNEL).setSmallIcon(com.gathin.cameratest.R.drawable.ic_security)
            .setContentTitle("VintLens sign-in ends soon").setContentText(text).setStyle(new Notification.BigTextStyle().bigText(text))
            .setContentIntent(open(null)).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE).build();
        if(nm().areNotificationsEnabled())nm().notify(RENEW_NOTICE,n);
        else ui.post(()->Toast.makeText(this,"VintLens: "+text,Toast.LENGTH_LONG).show());
    }
    void pollIfDue(){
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
    void poll(boolean pushHint){
        if(!running)return;
        if(!options.enabled()||!vault.usable()){ui.post(this::stopSelf);return;}
        if(!awake()){diagnostics().edit().putString("pollState","Paused: TV not interactive or keyguard locked").apply();return;}
        renewReminder();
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
                if(!options.matches(a)){blocked++;extras.record(a.kind,"Suppressed by notification settings",a.camera);continue;}
                if(crossDuplicate(a,false)){duplicates++;continue;}
                String camKey=a.history!=null?a.history.panel+":"+a.history.device:"";
                Long localAt=camKey.isEmpty()?null:recentLocalAlerts.get(camKey);
                if(!"Doorbell pressed".equals(a.kind)&&localAt!=null&&System.currentTimeMillis()-localAt<=60000L){
                    duplicates++;extras.record(a.kind,"Suppressed (already alerted by Local AI)",a.camera);continue;
                }
                eligible++;
                if(newest==null)newest=a;
                else if(AlertWindow.prefer(a.kind,a.arm,a.time,newest.kind,newest.arm,newest.time)){extras.record(newest.kind,"Grouped under higher-priority or newer event",newest.camera);newest=a;}
                else extras.record(a.kind,"Grouped under higher-priority or newer event",a.camera);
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
    void backoff(){failedPolls=Math.min(5,failedPolls+1);long delay=AlertTiming.backoffMs(failedPolls);nextPollAllowed=SystemClock.elapsedRealtime()+delay;diagnostics().edit().putString("retryDelay","Backing off "+(delay/1000L)+" seconds").apply();}
    void deliverReal(VivintClient.Alert event,long requestedAt,long receivedAt,long requestMs,long previousSuccess,String source){
        if(!running||!awake()||!options.enabled()||!options.matches(event)||!vault.exists()||(AlertPreferences.isLocalMotion(event)&&!options.localMotionMatches(event,vault.sessionMarker()))){
            diagnostics().edit().putString("delivery","Event suppressed before popup: service, screen, preferences or session changed").apply();return;
        }
        if(MainActivity.visible&&!MainActivity.foregroundAlertAllowed()){
            diagnostics().edit().putString("delivery","In-app alert withheld on locked or inactive screen").apply();extras.record(event.kind,"Withheld on locked screen",event.camera);return;
        }
        long now=SystemClock.elapsedRealtime();
        String panel=alertPanel(event);
        if(!alertWindow.allows(event.kind,event.arm,panel,now)){
            diagnostics().edit().putString("priorityDecision","Suppressed equal/lower-priority "+event.kind+" ("+event.arm+") · "+((alertWindow.remaining(now)+999)/1000)+"s remaining").apply();
            extras.record(event.kind,"Suppressed during active priority window",event.camera);if(AlertPreferences.isLocalMotion(event))diagnostics().edit().putString("motionDecision","Suppressed by active notification priority").apply();return;
        }
        boolean replacing=activeAlert!=null;
        if(showEvent(event)){
            if(AlertPreferences.isLocalMotion(event)){
                int idx=event.key.indexOf(":local-motion:");
                if(idx>0)recentLocalAlerts.put(event.key.substring(0,idx),System.currentTimeMillis());
                String prefix="Motion detected".equals(event.kind)?"basic51":"ai51";diagnostics().edit().putLong("motionDelivered",diagnostics().getLong("motionDelivered",0)+1).putLong(prefix+"Delivered",diagnostics().getLong(prefix+"Delivered",0)+1).putString(prefix+"Decision","Notification submitted").putString("motionDecision","Notification submitted").apply();
            }
            extras.record(event.kind,replacing?"Replaced previous alert":"Displayed or submitted",event.camera);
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
        }else{extras.record(event.kind,"No notification surface available",event.camera);if(AlertPreferences.isLocalMotion(event))diagnostics().edit().putString("motionDecision","No notification surface available").apply();}
    }
    boolean showEvent(VivintClient.Alert a){
        boolean test=isTest(a);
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
                    .setSmallIcon(R.drawable.ic_security).setContentTitle("VintLens: "+(AlertPreferences.isLocalMotion(a)?("Person lingering".equals(a.kind)?"Local person lingering":"Person seen".equals(a.kind)?"Local person detected":"Vehicle seen".equals(a.kind)?"Local vehicle detected":"Animal seen".equals(a.kind)?"Local animal detected":"Local motion detected"):a.kind))
                    .setContentText(a.camera+" · "+a.arm).setContentIntent(view)
                    .addAction(new Notification.Action.Builder(null,"View",view).build())
                    .addAction(new Notification.Action.Builder(null,"Dismiss",dismiss).build())
                    .setTimeoutAfter(duration).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE).build();
                if(nm().areNotificationsEnabled()){nm().notify(EVENT,n);posted=true;}
            }catch(RuntimeException e){error=" · "+e.getClass().getSimpleName();}
            if(!posted&&MainActivity.visible&&!test)toast=MainActivity.foregroundAlert(a.kind);
        }
        boolean delivered=overlayShown||posted||toast;
        if(delivered&&options.get("chime",false))playChime(a.kind);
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
            expiry=()->{if(activeAlert!=null&&!isTest(activeAlert))extras.record(activeAlert.kind,"Timed out",activeAlert.camera);alertWindow.clear();closePopup("Configured timeout elapsed");if(worker==null)stopSelf();};
            ui.postDelayed(expiry,duration);
        }
        if(!test)diagnostics().edit().putString("delivery",overlayShown?"Overlay submitted":posted?"System notification submitted":toast?"In-app toast submitted":"No popup submitted; check TV permissions").apply();
        if(test)diagnostic((overlayShown?"Overlay window added":granted?"Overlay window failed":"Overlay permission not granted")
            +" · "+(overlayShown?"No duplicate system alert":posted?"System notification submitted":"System notification not submitted")+error
            +" · Timeout "+options.durationFor(test)+" seconds. TV firmware may hide a submitted window.");
        return delivered;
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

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

/** Alert popup window and its live, recorded, snapshot and local previews. */
abstract class AlertPopup extends Service {
    static final int RUNNING=40,EVENT=41,RENEW_NOTICE=42;
    static final String STATUS_CHANNEL="security_status",ALERT_CHANNEL="security_events";
    static final String DISMISS="com.gathin.cameratest.DISMISS",TEST="com.gathin.cameratest.TEST";
    final AlertWindow alertWindow=new AlertWindow();
    volatile VivintClient.Alert activeAlert;
    SharedPreferences.OnSharedPreferenceChangeListener preferenceListener;
    static boolean isTest(VivintClient.Alert a){return a!=null&&("test".equals(a.key)||a.key.startsWith("test:"));}
    static boolean test(Context c,String camera){return test(c,camera,false,"");}
    static boolean test(Context c,String camera,boolean delayed){return test(c,camera,delayed,"");}
    static boolean test(Context c,String camera,boolean delayed,String cameraKey){
        Intent i=new Intent(c,AlertService.class).setAction(TEST).putExtra("camera",camera).putExtra("delayed",delayed).putExtra("cameraKey",cameraKey==null?"":cameraKey);
        try{c.startForegroundService(i);return true;}catch(RuntimeException ignored){return false;}
    }
    final Handler ui=new Handler(Looper.getMainLooper());
    ScheduledExecutorService worker,motionWorker;
    volatile LocalMotionMonitor localMotion;
    volatile Map<String,String> localArms=Collections.emptyMap();
    volatile long localArmsAt;
    volatile String localArmsSession="";
    AlertExtras extras;
    int failedPolls;
    volatile RealtimeSubscriber realtime;
    final java.util.concurrent.atomic.AtomicBoolean validatingDing=new java.util.concurrent.atomic.AtomicBoolean();
    long lastDingCheck=-10000L;
    final java.util.concurrent.atomic.AtomicLong cameraHintAt=new java.util.concurrent.atomic.AtomicLong();
    long lastHintPoll=-10000L;
    final Map<String,Long> recentPushDoorbells=new HashMap<>(),recentHistoryDoorbells=new HashMap<>();
    final Map<String,Long> recentLocalAlerts=new ConcurrentHashMap<>();
    final ExecutorService previewWorker=Executors.newSingleThreadExecutor();
    org.videolan.libvlc.LibVLC previewVlc;
    org.videolan.libvlc.MediaPlayer previewPlayer;
    org.videolan.libvlc.Media previewMedia;
    volatile int previewGeneration;
    java.io.File popupClip;
    LocalEventPreview pendingLocalPreview;
    org.videolan.libvlc.util.VLCVideoLayout localLiveLayout;
    TextView localClipStatus;
    Button localReplay;
    boolean localFirstFrame;
    final LocalClipHandoff localClipHandoff=new LocalClipHandoff();
    Runnable localPreparationTimeout;
    android.graphics.Bitmap localPopupBitmap;
    androidx.media3.exoplayer.ExoPlayer popupStream;
    androidx.media3.ui.AspectRatioFrameLayout popupStreamFrame;
    TextureView popupTexture;
    ImageView popupImage;
    Runnable historicalGuard;
    Runnable previewGuard;
    android.media.ToneGenerator tone;
    long started;
    volatile boolean running;
    static volatile boolean monitoring;
    static boolean monitoring(){return monitoring;}
    long nextPollAllowed,lastPollFinished=-1;
    AlertPreferences options;
    SessionVault vault;
    WindowManager windows;
    View overlay;
    Runnable expiry,pendingTest;
    long popupShownAt,popupDeadline;
    TextView popupCountdown;
    Runnable countdownTick;
    boolean previewOutput;
    ProgressBar previewLoading;
    long previewRequestedAt,previewPlayerAt;
    boolean previewFallbackReported;
    boolean previewCacheHit;
    long previewLookupMs;
    long previewReadySince,lastPreviewFrames,lastPreviewFrameAt;
    boolean autoOpenRequested;
    Runnable previewTimeout;
    BroadcastReceiver screenReceiver;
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
    static final Map<String,Ticket> tickets=new LinkedHashMap<>();
    static final class Ticket{
        final String camera;final long expires;
        Ticket(String c,long lifetime){camera=c;expires=SystemClock.elapsedRealtime()+lifetime;}
    }
    static synchronized String ticket(String camera,long lifetime){
        String token=UUID.randomUUID().toString();tickets.put(token,new Ticket(camera,lifetime));
        while(tickets.size()>32)tickets.remove(tickets.keySet().iterator().next());return token;
    }
    static synchronized String consume(Intent intent){
        if(intent==null)return null;
        String token=intent.getStringExtra("alertTicket");intent.removeExtra("alertTicket");intent.removeExtra("camera");
        Ticket t=token==null?null:tickets.remove(token);
        return t!=null&&t.expires>=SystemClock.elapsedRealtime()?t.camera:null;
    }
    static String alertPanel(VivintClient.Alert event){
        int separator=event.key.indexOf(':');
        return separator>0?event.key.substring(0,separator):null;
    }
    boolean previewAuthorized(){
        if(!awake()||!vault.exists())return false;
        SharedPreferences security=getSharedPreferences("view_security",MODE_PRIVATE);
        long grant=vault.rememberedUntil(security.getString("mode","balanced"),security.getInt("hours",168));
        return grant>System.currentTimeMillis();
    }
    boolean testPreviewAllowed(VivintClient.Alert event){
        boolean test=isTest(event);
        boolean local=AlertPreferences.isLocalMotion(event);
        return (previewAuthorized()||(test&&MainActivity.visible))&&(!MainActivity.visible||test||local);
    }
    void playChime(String kind){
        try{
            if(tone!=null)tone.release();
            tone=new android.media.ToneGenerator(android.media.AudioManager.STREAM_MUSIC,38);
            int id=android.media.ToneGenerator.TONE_PROP_BEEP;
            int dur=180;
            if("Doorbell pressed".equals(kind)){id=android.media.ToneGenerator.TONE_PROP_BEEP2;dur=320;}
            else if("Person seen".equals(kind)||"Person lingering".equals(kind)){id=android.media.ToneGenerator.TONE_PROP_ACK;dur=220;}
            else if("Vehicle seen".equals(kind)){id=android.media.ToneGenerator.TONE_SUP_PIP;dur=240;}
            else if("Animal seen".equals(kind)){id=android.media.ToneGenerator.TONE_PROP_PROMPT;dur=220;}
            tone.startTone(id,dur);
        }catch(RuntimeException ignored){}
    }
    private static VivintClient.Stream pickSdStream(List<VivintClient.Stream> streams){
        VivintClient.Stream fallback=null;
        for(VivintClient.Stream s:streams){
            if(fallback==null)fallback=s;
            if(s.label.startsWith("SD")&&!s.label.contains("without Opus"))return s;
        }
        for(VivintClient.Stream s:streams)if(s.label.startsWith("SD"))return s;
        return fallback;
    }
    void startPreview(VivintClient.Alert event,org.videolan.libvlc.util.VLCVideoLayout layout,TextView state){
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
                if(event.key.startsWith("test:")){
                    String explicitKey=event.key.substring(5);
                    for(VivintClient.Camera camera:cameras){
                        if(!explicitKey.equals(camera.key))continue;
                        matches=1;chosen=pickSdStream(camera.streams);break;
                    }
                }else{
                    for(VivintClient.Camera camera:cameras){
                        if(!camera.name.equalsIgnoreCase(event.camera))continue;
                        if(!isTest(event)&&!AlertExtras.panel(camera.key).equals(AlertExtras.panel(event.key)))continue;
                        matches++;
                        chosen=pickSdStream(camera.streams);
                    }
                }
                final VivintClient.Stream stream=matches==1?chosen:null;
                final boolean local=AlertPreferences.isLocalMotion(event);
                ui.post(()->{
                    if(generation!=previewGeneration||overlay==null||!(local?localImageAllowed(event,vault.sessionMarker()):testPreviewAllowed(event)))return;
                    previewCacheHit=cacheHit;
                    previewLookupMs=SystemClock.elapsedRealtime()-previewRequestedAt;
                    diagnostics().edit().putString("previewLookup",(cacheHit?"Memory cache hit":"Camera lookup (cache miss or queued refresh)")+" · "+previewLookupMs+" ms").apply();
                    if(stream==null){
                        finishPreviewLoading();
                        if(local){if(popupImage!=null)popupImage.setVisibility(View.VISIBLE);if(state!=null)state.setText("Detection snapshot · Live video unavailable");}
                        else if(state!=null)state.setText("Preview unavailable");
                        diagnostics().edit().putString("previewState","No unique compatible stream").apply();return;
                    }
                    try{
                        int cacheMs=options.fastPreviewBuffer()?350:500;
                        ArrayList<String> args=new ArrayList<>(Arrays.asList("--quiet","--network-caching="+cacheMs,"--no-video-title-show"));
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
                                if(count>0){previewOutput=true;if(state!=null)state.setText(local?"Detection snapshot · Connecting live video…":"Connecting video…");diagnostics().edit().putString("previewState","Video output reported; waiting for frames").apply();}
                                if(type==org.videolan.libvlc.MediaPlayer.Event.EncounteredError||type==org.videolan.libvlc.MediaPlayer.Event.EndReached){
                                    vault.invalidateCameraInventory();
                                    if(local){stopVlcOnly();if(popupImage!=null)popupImage.setVisibility(View.VISIBLE);if(state!=null)state.setText("Detection snapshot · Live video unavailable");}
                                    else{stopPreview();if(state!=null)state.setText("Preview unavailable · Open camera to retry");}
                                    diagnostics().edit().putString("previewState","Player ended or reported error").apply();
                                }
                            });
                        });
                        previewOutput=false;previewReadySince=0;lastPreviewFrames=0;lastPreviewFrameAt=0;autoOpenRequested=false;previewFallbackReported=false;
                        previewPlayerAt=SystemClock.elapsedRealtime();
                        diagnostics().edit().putString("previewState","Connecting using TextureView · "+(options.softwarePreview()?"software":"hardware")+" decoder · "+cacheMs+" ms buffer").apply();
                        previewPlayer.play();
                        previewTimeout=()->{
                            if(generation==previewGeneration&&!previewOutput){
                                if(local){stopVlcOnly();if(popupImage!=null)popupImage.setVisibility(View.VISIBLE);if(state!=null)state.setText("Detection snapshot · Live video unavailable");}
                                else{stopPreview();if(state!=null)state.setText("Preview unavailable · Open camera to retry");}
                                diagnostics().edit().putString("previewState","Video output startup timed out").apply();
                            }
                        };
                        ui.postDelayed(previewTimeout,20000L);
                        previewGuard=new Runnable(){public void run(){
                            if(generation!=previewGeneration)return;
                            boolean allowed=local?localImageAllowed(event,vault.sessionMarker()):(testPreviewAllowed(event)&&options.previewEnabled());
                            if(!allowed){stopPreview();if(state!=null)state.setText("Preview hidden for privacy or performance");diagnostics().edit().putString("previewState","Stopped for privacy or foreground app performance").apply();return;}
                            updatePreviewProgress(event,state);
                            ui.postDelayed(this,1000);
                        }};
                        ui.postDelayed(previewGuard,1000);
                    }catch(RuntimeException|LinkageError e){
                        if(local){stopVlcOnly();if(popupImage!=null)popupImage.setVisibility(View.VISIBLE);if(state!=null)state.setText("Detection snapshot · Live video unavailable");}
                        else{stopPreview();if(state!=null)state.setText("Preview unavailable");}
                    }
                });
            }catch(Exception e){ui.post(()->{if(generation==previewGeneration){finishPreviewLoading();if(AlertPreferences.isLocalMotion(event)){if(popupImage!=null)popupImage.setVisibility(View.VISIBLE);if(state!=null)state.setText("Detection snapshot · Live video unavailable");}else if(state!=null)state.setText("Preview unavailable");diagnostics().edit().putString("previewState","Camera discovery failed").apply();}});}
        });
    }
    void startHistoricalPreview(VivintClient.Alert event,org.videolan.libvlc.util.VLCVideoLayout layout,TextView state){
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
    boolean historicalActive(int generation,String session){
        return generation==previewGeneration&&!session.isEmpty()&&session.equals(vault.sessionMarker())&&awake()&&!MainActivity.visible;
    }
    void installHistoricalGuard(int generation,TextView state,String mode){
        if(historicalGuard!=null)ui.removeCallbacks(historicalGuard);
        historicalGuard=new Runnable(){public void run(){
            if(generation!=previewGeneration)return;
            if(!previewAuthorized()||MainActivity.visible||!mode.equals(options.previewMode())){stopPreview();state.setText("Preview hidden for privacy or performance");return;}
            ui.postDelayed(this,1000L);
        }};
        ui.postDelayed(historicalGuard,1000L);
    }
    @androidx.media3.common.util.UnstableApi
    void startRecordedStream(VivintClient.Alert event,org.videolan.libvlc.util.VLCVideoLayout layout,TextView state,String url,int generation,String session,long began){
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
    void startHistoricalSnapshot(VivintClient.Alert event,org.videolan.libvlc.util.VLCVideoLayout layout,TextView state,boolean liveFallback){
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
    long displayedPreviewFrames(){
        if(previewMedia==null)return -1;
        try{
            Object stats=previewMedia.getClass().getMethod("getStats").invoke(previewMedia);
            if(stats==null)return 0;
            return ((Number)stats.getClass().getField("displayedPictures").get(stats)).longValue();
        }catch(Exception|LinkageError e){return -1;}
    }
    void updatePreviewProgress(VivintClient.Alert event,TextView state){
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
        if(previewReadySince>0){
            finishPreviewLoading();
            if(AlertPreferences.isLocalMotion(event)&&popupImage!=null)popupImage.setVisibility(View.INVISIBLE);
            if(state!=null)state.setText("Live preview · Muted");
        }
        else if(previewOutput&&now-previewPlayerAt>=10000L){
            finishPreviewLoading();
            if(AlertPreferences.isLocalMotion(event)&&popupImage!=null)popupImage.setVisibility(View.INVISIBLE);
            if(state!=null)state.setText("Preview connected · Muted");
            if(!previewFallbackReported){previewFallbackReported=true;diagnostics().edit().putString("previewState","Video output reported; displayed frames not confirmed · "+(now-previewRequestedAt)+" ms").apply();}
        }
    }

    void finishPreviewLoading(){if(previewLoading!=null)previewLoading.setVisibility(View.GONE);}
    void stopVlcOnly(){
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
    }
    void stopPreview(){
        previewGeneration++;
        finishPreviewLoading();
        if(popupStream!=null){androidx.media3.exoplayer.ExoPlayer old=popupStream;popupStream=null;try{old.release();}catch(RuntimeException ignored){}}
        if(popupStreamFrame!=null)popupStreamFrame.setVisibility(View.GONE);
        if(historicalGuard!=null){ui.removeCallbacks(historicalGuard);historicalGuard=null;}
        if(popupImage!=null){popupImage.setImageDrawable(null);popupImage.setVisibility(View.GONE);}
        stopVlcOnly();
        localLiveLayout=null;
        if(popupClip!=null){LocalEventPreview.deleteClip(popupClip);popupClip=null;}
        if(localReplay!=null)localReplay.setVisibility(View.GONE);
        localReplay=null;localClipStatus=null;localFirstFrame=false;
        cancelLocalPreparationTimeout();localClipHandoff.cancelRequest();
        if(localPopupBitmap!=null){localPopupBitmap.recycle();localPopupBitmap=null;}
    }
    boolean localImageAllowed(VivintClient.Alert event,String marker){
        return running&&previewAuthorized()&&!options.get("lowMemory",false)&&!marker.isEmpty()&&marker.equals(vault.sessionMarker())&&options.localMotionMatches(event,marker)&&!"Text only".equals(options.localPreviewMode());
    }
    void attachLocalPreview(LinearLayout box,VivintClient.Alert event,int width){
        LocalEventPreview captured=pendingLocalPreview;
        if(captured==null||!captured.key.equals(event.key)||!localImageAllowed(event,captured.session))return;
        int h=Math.min((width-dp(20))*9/16,Math.round(getResources().getDisplayMetrics().heightPixels*0.23f));
        FrameLayout frame=new FrameLayout(this);frame.setBackgroundColor(Color.BLACK);frame.setFocusable(false);
        localPopupBitmap=android.graphics.Bitmap.createBitmap(captured.pixels,LocalMotionMonitor.WIDTH,LocalMotionMonitor.HEIGHT,android.graphics.Bitmap.Config.ARGB_8888);
        popupImage=new ImageView(this);popupImage.setScaleType(ImageView.ScaleType.FIT_CENTER);popupImage.setImageBitmap(localPopupBitmap);
        boolean deferred=captured.status.startsWith("Preparing recent recording");
        if("Snapshot + Live video".equals(options.localPreviewMode())){
            localLiveLayout=new org.videolan.libvlc.util.VLCVideoLayout(this);
            localLiveLayout.setFocusable(false);
            frame.addView(localLiveLayout,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
        }else if("Recorded video".equals(options.localPreviewMode())&&(captured.clip!=null||deferred)){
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
        if(captured.topBox!=null&&captured.topBox.length==4&&!options.get("passivePopup",false)&&!isTest(event)){
            final float[] boxCoords=captured.topBox.clone();
            Button ignoreBtn=popupButton("Ignore this spot (false alert)",false);
            ignoreBtn.setTextSize(12);
            ignoreBtn.setOnClickListener(v->{
                int idx=event.key.indexOf(":local-motion:");
                String camKey=idx>0?event.key.substring(0,idx):"";
                if(camKey.isEmpty()){dismissPopup("Dismiss button");return;}
                DetectionZones.MaskResult res=DetectionZones.addMaskedBox(options.aiZoneFor(camKey),boxCoords[0],boxCoords[1],boxCoords[2],boxCoords[3]);
                if(res.added){
                    options.setAiZoneFor(camKey,res.serialized);
                    Toast.makeText(this,"Masked false detection spot on "+event.camera,Toast.LENGTH_SHORT).show();
                    dismissPopup("Masked false detection spot");
                }else{
                    Toast.makeText(this,res.reason!=null?res.reason:"Could not mask this spot",Toast.LENGTH_SHORT).show();
                    dismissPopup(res.reason!=null?res.reason:"Mask skipped");
                }
            });
            LinearLayout.LayoutParams igp=new LinearLayout.LayoutParams(-1,dp(34));igp.topMargin=dp(4);
            box.addView(ignoreBtn,igp);
        }
    }
    void localStatus(String message){
        if(localClipStatus!=null)localClipStatus.setText(message);
        diagnostics().edit().putString("localPreview53Status",message).putString("previewState",message).apply();
    }
    @androidx.media3.common.util.UnstableApi
    void startLocalPreview(VivintClient.Alert event){
        LocalEventPreview captured=pendingLocalPreview;if(captured==null)return;
        final String marker=captured.session;
        if(!localImageAllowed(event,marker)){stopPreview();return;}
        diagnostics().edit().putString("previewSource","Local detection frame").apply();
        if("Snapshot + Live video".equals(options.localPreviewMode())&&localLiveLayout!=null){
            localStatus("Detection snapshot · Connecting live video…");
            startPreview(event,localLiveLayout,localClipStatus);
            return;
        }
        final int generation=++previewGeneration;
        historicalGuard=new Runnable(){public void run(){
            if(generation!=previewGeneration)return;
            if(!localImageAllowed(event,marker)){stopPreview();return;}ui.postDelayed(this,500L);
        }};ui.postDelayed(historicalGuard,500L);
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
    void cancelLocalPreparationTimeout(){if(localPreparationTimeout!=null){ui.removeCallbacks(localPreparationTimeout);localPreparationTimeout=null;}}
    void failDeferredLocalClip(String key,String reason){
        VivintClient.Alert event=activeAlert;
        if(event==null||!event.key.equals(key)||!localClipHandoff.complete(key))return;
        cancelLocalPreparationTimeout();
        if(!localImageAllowed(event,vault.sessionMarker())){stopPreview();return;}
        localStatus(reason);
        diagnostics().edit().putString("liveClipStage55",reason).apply();
    }
    void applyDeferredLocalClip(LocalEventPreview ready){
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
    void playLocalClip(VivintClient.Alert event,String marker,int generation){
        playLocalClip(event,marker,generation,false);
    }
    @androidx.media3.common.util.UnstableApi
    void playLocalClip(VivintClient.Alert event,String marker,int generation,boolean softwareRetry){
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
    void finishLocalVideo(androidx.media3.exoplayer.ExoPlayer player,int generation,String reason){
        if(generation!=previewGeneration||player!=popupStream)return;
        popupStream=null;if(player!=null)try{player.release();}catch(RuntimeException ignored){}
        if(popupStreamFrame!=null)popupStreamFrame.setVisibility(View.GONE);
        if(popupImage!=null)popupImage.setVisibility(View.VISIBLE);
        if(localReplay!=null&&popupClip!=null)localReplay.setVisibility(View.VISIBLE);
        if(previewTimeout!=null){ui.removeCallbacks(previewTimeout);previewTimeout=null;}
        diagnostics().edit().putString("livePlaybackStage55",reason).apply();
        localStatus(reason+" · Snapshot shown");
    }
        int popupWidth(){
        float fraction="Small".equals(options.size())?0.20f:"Large".equals(options.size())?0.32f:0.26f;
        int screen=getResources().getDisplayMetrics().widthPixels;
        return Math.min(dp(400),Math.max(dp(160),Math.round(screen*fraction)));
    }
    int dp(int v){return Math.round(v*getResources().getDisplayMetrics().density);}
    GradientDrawable popupButtonBackground(int color,int edge){
        GradientDrawable bg=new GradientDrawable();bg.setColor(color);bg.setCornerRadius(dp(8));bg.setStroke(dp(2),edge);return bg;
    }
    Button popupButton(String name,boolean primary){
        Button b=new Button(this);b.setAllCaps(false);b.setText(name);b.setTextSize(14);b.setTextColor(primary?0xff102030:Color.WHITE);
        StateListDrawable bg=new StateListDrawable();
        bg.addState(new int[]{android.R.attr.state_focused},popupButtonBackground(primary?0xffd8f3ff:0xff344b61,0xff9edcff));
        bg.addState(new int[]{},popupButtonBackground(primary?0xffa3ddff:0xff263749,0xff526a80));
        b.setBackground(bg);b.setFocusable(true);return b;
    }
    boolean showOverlay(VivintClient.Alert a){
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
            String localLabel="Person lingering".equals(a.kind)?"Local person lingering":"Person seen".equals(a.kind)?"Local person detected":"Vehicle seen".equals(a.kind)?"Local vehicle detected":"Animal seen".equals(a.kind)?"Local animal detected":"Local motion detected";
            TextView detail=new TextView(this);detail.setText((AlertPreferences.isLocalMotion(a)?localLabel:a.kind)+"\n"+a.camera+" · "+a.arm);detail.setTextColor(Color.WHITE);detail.setTextSize(14);detail.setMaxLines(3);box.addView(detail);
            boolean interactive=!options.get("passivePopup",false)||(isTest(a)&&MainActivity.visible);
            org.videolan.libvlc.util.VLCVideoLayout preview=null;
            TextView previewStatus=null;
            if(!AlertPreferences.isLocalMotion(a)&&options.previewEnabled()&&testPreviewAllowed(a)&&!options.get("lowMemory",false)){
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
            if(interactive&&!isTest(a)){
                int lidx=a.key.indexOf(":local-motion:");
                final String snoozeKey=lidx>0?a.key.substring(0,lidx):(a.history!=null?a.history.panel+":"+a.history.device:"");
                if(!snoozeKey.isEmpty()){
                    Button snoozeBtn=popupButton("Snooze "+a.camera+" (30m)",false);
                    snoozeBtn.setTextSize(12);
                    snoozeBtn.setOnClickListener(v->{
                        options.setCameraSnoozeUntil(snoozeKey,System.currentTimeMillis()+30L*60*1000);
                        Toast.makeText(this,"Snoozed "+a.camera+" alerts for 30 minutes",Toast.LENGTH_SHORT).show();
                        dismissPopup("Snoozed "+a.camera+" for 30 minutes");
                    });
                    LinearLayout.LayoutParams snp=new LinearLayout.LayoutParams(-1,dp(34));snp.topMargin=dp(4);
                    box.addView(snoozeBtn,snp);
                }
            }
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
                if(!isTest(a)&&!AlertTiming.LIVE.equals(options.previewMode()))startHistoricalPreview(a,preview,previewStatus);
                else startPreview(a,preview,previewStatus);
            }
            return true;
        }catch(RuntimeException e){diagnostics().edit().putString("windowVisibility","Overlay creation failed: "+e.getClass().getSimpleName()).apply();hideOverlay();return false;}
    }
    void dismissPopup(){dismissPopup("System notification dismiss");}
    void dismissPopup(String reason){
        if(pendingTest!=null){ui.removeCallbacks(pendingTest);pendingTest=null;}
        if(activeAlert!=null&&!isTest(activeAlert))extras.record(activeAlert.kind,reason,activeAlert.camera);
        alertWindow.clear();
        closePopup(reason);if(worker==null)stopSelf();
    }
    void closePopup(String reason){
        if(activeAlert!=null)diagnostics().edit().putString("popupClosed",reason+" · after "+Math.max(0,(SystemClock.elapsedRealtime()-popupShownAt)/1000)+" seconds · "+EventTimestamp.display(System.currentTimeMillis())).apply();
        clearPopup();
    }
    void clearPopup(){hideOverlay();nm().cancel(EVENT);activeAlert=null;}
    void hideOverlay(){
        if(countdownTick!=null){ui.removeCallbacks(countdownTick);countdownTick=null;}
        popupCountdown=null;
        stopPreview();previewLoading=null;popupImage=null;popupTexture=null;popupStreamFrame=null;
        if(expiry!=null){ui.removeCallbacks(expiry);expiry=null;}
        if(overlay!=null){try{windows.removeView(overlay);}catch(RuntimeException ignored){}overlay=null;}
    }

    // Implemented by the screen classes that extend this one.
    abstract SharedPreferences diagnostics();
    abstract NotificationManager nm();
    abstract PendingIntent open(String camera);
    abstract PendingIntent open(String camera,long lifetime);
    abstract boolean awake();
}

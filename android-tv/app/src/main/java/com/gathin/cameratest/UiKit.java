package com.gathin.cameratest;

import android.Manifest;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import android.text.InputType;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.widget.*;
import org.videolan.libvlc.LibVLC;
import org.videolan.libvlc.Media;
import org.videolan.libvlc.MediaPlayer;
import org.videolan.libvlc.util.VLCVideoLayout;
import java.util.*;
import java.util.concurrent.*;

/** Shared state and view-building helpers for the TV screens. */
abstract class UiKit extends Activity {
    static volatile boolean visible=false;
    static volatile java.lang.ref.WeakReference<MainActivity> foreground=new java.lang.ref.WeakReference<>(null);
    static boolean motionSettingsAllowed(){
        MainActivity a=foreground.get();
        return visible&&a!=null&&!a.stopped&&"settings".equals(a.screen)&&a.sessionUntil>System.currentTimeMillis()&&a.viewUntil>System.currentTimeMillis()&&a.settingsUntil>SystemClock.elapsedRealtime();
    }
    static boolean motionTestActive(){MainActivity a=foreground.get();return motionSettingsAllowed()&&a!=null&&a.motionTestOpen;}
    static boolean motionForegroundAllowed(){return !visible||motionSettingsAllowed();}
    static boolean foregroundAlertAllowed(){
        MainActivity a=foreground.get();
        if(a==null||!visible||a.stopped||a.isFinishing()||a.isDestroyed()||!a.unlockedScreen()
            ||"settingsPin".equals(a.screen)||"changePin".equals(a.screen)
            ||a.sessionUntil<=System.currentTimeMillis()||a.viewUntil<=System.currentTimeMillis())return false;
        return true;
    }
    static boolean foregroundAlert(String kind){
        MainActivity a=foreground.get();
        if(a==null||!foregroundAlertAllowed())return false;
        a.showNotice("VintLens: "+kind);
        return true;
    }
    static final int BG=0xff0b1420, PANEL=0xff182635, WHITE=0xfff5f8fc, MUTED=0xffa8bdd0, ACCENT=0xffa3ddff;
    static final int OVERLAY_PERMISSION=201;
    int gridPage=0, selectedIndex=0;
    Runnable patrolTick;
    boolean authForm=false, primaryAdded=false;
    boolean controlsHidden=false;
    Button authPrimary,authSecondary;
    Runnable pinBack;
    boolean loginEditor;
    /** True while signing in again to restart the 30-day session (PIN and settings are kept). */
    boolean renewing;
    String loginEmail="",loginPassword="";
    CharSequence authPrimaryLabel;
    ProgressBar authProgress;
    final java.util.Map<View,Integer> hiddenAuthViews=new java.util.LinkedHashMap<>();
    final List<EditText> numericFields=new ArrayList<>();
    EditText numericTarget;
    TextView numericEntryLabel;
    final List<Button> numericKeys=new ArrayList<>();
    boolean keypadAdded=false;
    int singleFocus=0;
    boolean confirmDown=false;
    TextView audioStatus;
    int testRequest=0;
    LinearLayout singleBar;
    TextView singleHeading;
    VivintClient.Camera activeCamera;
    boolean activeHd=true, activeAudio=false;
    VivintClient.Overview overview;
    long overviewAt=0;
    final ArrayList<VivintClient.Camera> allCameras=new ArrayList<>();
    final Runnable hideControls=()->{
        if("single".equals(this.screen)&&singleBar!=null&&this.singleCanvas!=null){
            singleBar.setVisibility(View.GONE);if(this.shiftControls!=null)this.shiftControls.setVisibility(View.GONE);controlsHidden=true;this.singleCanvas.requestFocus();
        }
    };
    String singleReturn="grid";
    long permissionTripUntil=0, ignoreConfirmUntil=0;
    boolean permissionTrip=false;
    View singleCanvas;
    final ArrayList<View> tileButtons=new ArrayList<>();
    final ExecutorService worker=Executors.newSingleThreadExecutor();
    final Handler ui=new Handler(Looper.getMainLooper());
    final Handler playback=new Handler(Looper.getMainLooper());
    final List<Slot> players=new ArrayList<>();
    VideoView recordedVideo;
    java.io.File privateEventClip;
    volatile int clipRequest,thumbnailGeneration;
    final ExecutorService thumbnailWorker=Executors.newFixedThreadPool(2);
    final android.util.LruCache<String,android.graphics.Bitmap> thumbCache=new android.util.LruCache<String,android.graphics.Bitmap>(6*1024*1024){
        @Override protected int sizeOf(String key,android.graphics.Bitmap b){return b.getAllocationByteCount();}
    };
    final Map<String,Long> thumbTimes=new HashMap<>();
    androidx.media3.exoplayer.ExoPlayer streamPlayer;
    TimeShiftRecorder timeShift;
    final ExecutorService shiftWorker=Executors.newSingleThreadExecutor();
    long shiftReportAt,queuedShiftBehind=-1;
    boolean shiftTouch;
    ProgressBar shiftLoading;
    final Runnable commitShiftSeek=this::commitQueuedShift;
    androidx.media3.exoplayer.ExoPlayer shiftPlayer;
    FrameLayout liveVideoFrame;
    androidx.media3.ui.PlayerView shiftView;
    LinearLayout shiftControls;
    SeekBar shiftTimeline;
    TextView shiftStatus,shiftStartLabel,shiftEndLabel;
    long shiftFirstFrameAt;
    SeekBar eventTimeline;
    Button shiftPause,shiftLive,dvrButton;
    boolean dvrEnabled,followDvrLive;
    long dvrBufferingSince;
    String dvrFailure="";
    long pendingShiftBehind=-1;
    boolean pendingShiftPause,shiftReplay,shiftUnavailable;
    int liveEpoch;
    long gridOpenedAt;
    final Map<String,String> gridTimings=new LinkedHashMap<>();
    long liveOpenedAt,liveAttemptAt;
    boolean shiftStartQueued;
    boolean liveTimingReported;
    long shiftStartedAt;
    boolean recordedEventMode;
    final ArrayList<ThumbRow> activeThumbnailRows=new ArrayList<>();
    static final class ThumbRow{
        VivintClient.History event;final ImageView image,placeholder;
        boolean loaded;
        ThumbRow(VivintClient.History e,ImageView v,ImageView placeholder){event=e;image=v;this.placeholder=placeholder;}
        void show(android.graphics.Bitmap bitmap){image.setImageBitmap(bitmap);placeholder.setVisibility(View.GONE);image.setVisibility(View.VISIBLE);loaded=true;}
    }
    float recordedSpeed=1f;
    boolean recordedMuted=true;
    android.media.MediaPlayer recordedPlayer;
    List<VivintClient.Camera> cameras=new ArrayList<>();
    LibVLC vlc;
    SessionVault vault;
    AlertPreferences alerts;
    VivintClient pending;
    LinearLayout root;
    TextView status;
    TextView noticeView;
    Button updateBanner;
    String availableUpdate;
    boolean updateDismissed,updateChecking;
    long lastUpdateCheckAt;
    String updateDetail="Checks GitHub Releases for newer Android TV versions.";
    final Runnable hideNotice=()->{
        if(noticeView!=null)noticeView.animate().alpha(0f).setDuration(350L).withEndAction(()->{if(noticeView!=null)noticeView.setVisibility(View.GONE);}).start();
    };
    void showNotice(String message){
        if(message==null||message.isEmpty())return;
        ui.post(()->{
            if(noticeView==null||isFinishing()||isDestroyed())return;
            ui.removeCallbacks(hideNotice);
            noticeView.animate().cancel();
            noticeView.setText(message);
            noticeView.setAlpha(0f);
            noticeView.setVisibility(View.VISIBLE);
            noticeView.animate().alpha(1f).setDuration(180L).start();
            ui.postDelayed(hideNotice,5600L);
        });
    }
    String appVersion(){
        try{
            android.content.pm.PackageInfo info=getPackageManager().getPackageInfo(getPackageName(),0);
            return info.versionName!=null?info.versionName:"";
        }catch(Exception e){return "";}
    }
    void checkForUpdates(boolean manual){
        long now=SystemClock.elapsedRealtime();
        if(updateChecking||(!manual&&lastUpdateCheckAt>0&&now-lastUpdateCheckAt<6L*3600L*1000L))return;
        updateChecking=true;
        if(manual){
            updateDetail="Checking for updates…";
            if("settings".equals(screen)&&"Account".equals(settingsCategory))showSettings();
        }
        final String current=appVersion();
        Thread t=new Thread(()->{
            UpdateChecker.Result result=UpdateChecker.check(current);
            ui.post(()->{
                updateChecking=false;
                lastUpdateCheckAt=SystemClock.elapsedRealtime();
                if(result.error!=null){
                    updateDetail=result.error;
                }else if(result.version!=null){
                    if(!result.version.equals(availableUpdate))updateDismissed=false;
                    availableUpdate=result.version;
                    updateDetail="VintLens "+result.version+" is available on GitHub Releases.";
                }else{
                    availableUpdate=null;
                    updateDetail=current.isEmpty()?"VintLens is up to date.":"VintLens "+current+" is up to date.";
                }
                if(isFinishing()||isDestroyed())return;
                if("grid".equals(screen)&&updateBanner!=null){
                    if(availableUpdate!=null&&!updateDismissed&&!notificationOnly){
                        updateBanner.setText("VintLens for TV "+availableUpdate+" is available  ·  How to update ›");
                        updateBanner.setVisibility(View.VISIBLE);
                    }else updateBanner.setVisibility(View.GONE);
                }else if("settings".equals(screen)&&"Account".equals(settingsCategory)){
                    showSettings();
                }
            });
        },"vintlens-update-check");
        t.setDaemon(true);
        t.start();
    }
    void showUpdateDialog(){
        if(availableUpdate==null)return;
        String version=availableUpdate;
        String body="A newer Android TV build (VintLens "+version+") is available on GitHub Releases:\n\n"
            +UpdateChecker.RELEASES_PAGE+"\n\n"
            +"Look for the latest \"VintLens for Android TV\" release and download VintLens-v"+version+".apk using the Downloader app on your TV, a USB drive, or ADB:\n\n"
            +"adb install -r VintLens-v"+version+".apk\n\n"
            +"Install it directly over your existing app (do not uninstall first) to keep your PIN, Vivint session and settings.";
        closeProtectedDialog();
        protectedDialog=new android.app.AlertDialog.Builder(this)
            .setTitle("Update available · VintLens "+version)
            .setMessage(body)
            .setPositiveButton("Close",null)
            .setNeutralButton("Open releases page",(d,w)->{
                try{startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(UpdateChecker.RELEASES_PAGE)));}
                catch(RuntimeException e){showNotice("No browser installed on this TV. Use Downloader or ADB.");}
            })
            .setNegativeButton("Later",(d,w)->{
                updateDismissed=true;
                if(updateBanner!=null)updateBanner.setVisibility(View.GONE);
            })
            .show();
    }
    volatile String screen="entry";
    String targetCamera;
    volatile boolean motionTestOpen;
    volatile int generation=0;
    int videoGeneration=0;
    boolean busy=false;
    volatile boolean stopped=false;
    volatile long sessionUntil=0,viewUntil=0,settingsUntil=0;
    boolean notificationEntry=false,notificationOnly=false;
    String settingsCategory="Cameras";
    BroadcastReceiver screenOff;
    final Runnable idle=()->{if(alerts.get("idleLock",false)&&!notificationOnly)lock("Camera access locked.");else expireView();};
    android.app.AlertDialog protectedDialog;
    void closeProtectedDialog(){
        motionTestOpen=false;
        if(protectedDialog!=null){protectedDialog.dismiss();protectedDialog=null;}
    }
    final Runnable settingsExpiry=()->{
        if("settings".equals(this.screen)||"changePin".equals(this.screen)||"manage".equals(this.screen)){
            closeProtectedDialog();settingsUntil=0;generation++;busy=false;showGrid();
        }
    };
    SharedPreferences securityPrefs(){return getSharedPreferences("view_security",MODE_PRIVATE);}
    String pinMode(){return securityPrefs().getString("mode","balanced");}
    int pinHours(){return securityPrefs().getInt("hours",168);}
    boolean sleepLock(){return "strict".equals(pinMode())||securityPrefs().getBoolean("sleep",false);}
    boolean notificationBypass(){return !"strict".equals(pinMode())&&securityPrefs().getBoolean("notification",true);}
    long normalGrant(){return vault.rememberedUntil(pinMode(),pinHours());}
    int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
    TextView text(String content,int size,int color){
        TextView t=new TextView(this);t.setText(content);t.setTextSize(size);t.setTextColor(color);return t;
    }
    GradientDrawable shape(int color,int stroke){
        GradientDrawable d=new GradientDrawable();d.setColor(color);d.setCornerRadius(dp(14));d.setStroke(dp(1),stroke);return d;
    }
    StateListDrawable focusBackground(){
        StateListDrawable d=new StateListDrawable();
        GradientDrawable focused=shape(0xff263b50,ACCENT);focused.setStroke(dp(2),ACCENT);
        d.addState(new int[]{android.R.attr.state_focused},focused);
        d.addState(new int[]{android.R.attr.state_pressed},shape(0xff304b61,ACCENT));
        d.addState(new int[]{},shape(PANEL,0xff2a384c));
        return d;
    }
    void page(String title,String detail,boolean scroll){
        ui.removeCallbacks(hideNotice);updateBanner=null;
        resetAuthFeedback();authForm=false;primaryAdded=false;numericFields.clear();numericTarget=null;numericKeys.clear();numericEntryLabel=null;keypadAdded=false;
        FrameLayout host=new FrameLayout(this);
        root=new LinearLayout(this);root.setOrientation(LinearLayout.VERTICAL);
        root.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR,new int[]{0xff142333,BG,0xff080e16}));
        root.setPadding(dp(22),dp(12),dp(22),dp(12));
        if(scroll){ScrollView view=new ScrollView(this);view.setFillViewport(true);view.addView(root);host.addView(view,new FrameLayout.LayoutParams(-1,-1));}
        else host.addView(root,new FrameLayout.LayoutParams(-1,-1));
        noticeView=text("",14,WHITE);noticeView.setGravity(Gravity.CENTER);noticeView.setFocusable(false);noticeView.setClickable(false);
        noticeView.setTypeface(android.graphics.Typeface.create("sans-serif-medium",android.graphics.Typeface.NORMAL));
        noticeView.setPadding(dp(18),dp(10),dp(18),dp(10));
        GradientDrawable nb=shape(0xf5142333,ACCENT);nb.setCornerRadius(dp(12));noticeView.setBackground(nb);noticeView.setElevation(dp(8));
        noticeView.setVisibility(View.GONE);
        FrameLayout.LayoutParams np=new FrameLayout.LayoutParams(-2,-2,Gravity.TOP|Gravity.CENTER_HORIZONTAL);np.topMargin=dp(56);np.leftMargin=dp(24);np.rightMargin=dp(24);
        host.addView(noticeView,np);
        setContentView(host);
        LinearLayout headingRow=new LinearLayout(this);headingRow.setGravity(Gravity.CENTER_VERTICAL);
        ImageView mark=new ImageView(this);mark.setImageResource(R.drawable.ic_security);mark.setScaleType(ImageView.ScaleType.FIT_CENTER);mark.setPadding(dp(3),dp(3),dp(3),dp(3));
        LinearLayout.LayoutParams markParams=new LinearLayout.LayoutParams(dp(30),dp(30));markParams.rightMargin=dp(14);headingRow.addView(mark,markParams);
        TextView heading=text(title,25,WHITE);heading.setTypeface(android.graphics.Typeface.create("sans-serif-medium",android.graphics.Typeface.NORMAL));
        heading.setSingleLine(true);heading.setEllipsize(android.text.TextUtils.TruncateAt.END);
        headingRow.addView(heading,new LinearLayout.LayoutParams(0,-2,1));
        TextView brand=text("VINTLENS",11,ACCENT);brand.setLetterSpacing(0.10f);brand.setPadding(dp(12),0,0,0);headingRow.addView(brand,new LinearLayout.LayoutParams(-2,-2));
        root.addView(headingRow);
        status=text(detail,13,MUTED);status.setPadding(0,dp(4),0,dp(8));root.addView(status);
    }
    GradientDrawable glass(){
        GradientDrawable d=new GradientDrawable(GradientDrawable.Orientation.TL_BR,new int[]{0xff1d3042,0xff142331,0xff101b28});
        d.setCornerRadius(dp(14));d.setStroke(dp(1),0xff34485a);return d;
    }
    StateListDrawable inputBackground(){
        StateListDrawable d=new StateListDrawable();
        GradientDrawable focused=shape(0xff122233,ACCENT);focused.setStroke(dp(2),ACCENT);
        d.addState(new int[]{android.R.attr.state_focused},focused);
        d.addState(new int[]{android.R.attr.state_selected},shape(0xff203b50,ACCENT));
        d.addState(new int[]{},shape(0xff142435,0xff526a80));return d;
    }
    StateListDrawable primaryBackground(){
        StateListDrawable d=new StateListDrawable();
        GradientDrawable focused=shape(0xffd8f3ff,0xffffffff);focused.setStroke(dp(2),0xffffffff);
        d.addState(new int[]{-android.R.attr.state_enabled},shape(0xff253646,0xff405468));
        d.addState(new int[]{android.R.attr.state_focused},focused);
        d.addState(new int[]{android.R.attr.state_pressed},shape(0xff8cc5e9,ACCENT));
        d.addState(new int[]{},shape(0xffb0ddf7,0xffb0ddf7));return d;
    }
    void section(String title){
        TextView t=text(title.toUpperCase(Locale.ROOT),12,ACCENT);
        t.setLetterSpacing(0.12f);t.setPadding(dp(5),dp(14),0,dp(4));root.addView(t);
    }
    EditText field(String hint,int type){
        EditText e=new EditText(this);e.setTextColor(WHITE);e.setHintTextColor(MUTED);e.setHint(hint);
        e.setId(View.generateViewId());e.setSingleLine(true);e.setInputType(type);
        e.setImeOptions(EditorInfo.IME_FLAG_NO_EXTRACT_UI|EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        e.setSaveEnabled(false);e.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        e.setTextSize(16);e.setBackground(inputBackground());e.setPadding(dp(13),0,dp(13),0);
        e.setSelectAllOnFocus(false);e.setTypeface(android.graphics.Typeface.create("sans-serif",0));
        if(authForm&&(type&InputType.TYPE_MASK_CLASS)==InputType.TYPE_CLASS_NUMBER){
            e.setShowSoftInputOnFocus(false);
            e.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(hint.toLowerCase(Locale.ROOT).contains("verification")?10:6)});
            e.setLetterSpacing(.2f);numericFields.add(e);
            if(numericTarget==null)selectNumericField(e);
            e.setOnFocusChangeListener((view,hasFocus)->{if(hasFocus)selectNumericField(e);});
            e.setOnClickListener(view->selectNumericField(e));
            e.addTextChangedListener(new android.text.TextWatcher(){public void beforeTextChanged(CharSequence x,int a,int n,int z){}public void onTextChanged(CharSequence x,int a,int before,int count){updateNumericEntry();}public void afterTextChanged(android.text.Editable x){}});
            e.setOnKeyListener((v,key,event)->{if(key!=KeyEvent.KEYCODE_DPAD_UP&&key!=KeyEvent.KEYCODE_DPAD_DOWN)return false;if(event.getAction()==KeyEvent.ACTION_UP&&!event.isCanceled()){int i=numericFields.indexOf(e);if(key==KeyEvent.KEYCODE_DPAD_UP){if(i>0)numericFields.get(i-1).requestFocus();}else if(i+1<numericFields.size())numericFields.get(i+1).requestFocus();else if(!numericKeys.isEmpty())numericKeys.get(0).requestFocus();}return true;});
        }
        LinearLayout.LayoutParams ep=new LinearLayout.LayoutParams(-1,dp(46));ep.topMargin=dp(7);
        root.addView(e,ep);return e;
    }
    Button makeButton(String label,Runnable action){
        Button b=new Button(this);b.setText(label);b.setAllCaps(false);b.setTextSize(14);b.setTextColor(WHITE);b.setTypeface(android.graphics.Typeface.create("sans-serif-medium",0));
        b.setBackground(focusBackground());b.setFocusable(true);b.setPadding(dp(10),dp(4),dp(10),dp(4));
        b.setOnClickListener(v->action.run());return b;
    }
    Button button(String label,Runnable action){
        if(authForm&&!primaryAdded)addKeypad();
        Button b=makeButton(label,()->{hideKeyboard();action.run();});
        if(authForm&&!primaryAdded){
            primaryAdded=true;b.setId(View.generateViewId());b.setBackground(primaryBackground());b.setTextColor(new android.content.res.ColorStateList(new int[][]{new int[]{-android.R.attr.state_enabled},new int[]{}},new int[]{MUTED,0xff102031}));b.setTextSize(16);
            authPrimary=b;authPrimaryLabel=label;
            if(!numericKeys.isEmpty()){for(int i=9;i<12;i++)numericKeys.get(i).setNextFocusDownId(b.getId());b.setNextFocusUpId(numericKeys.get(10).getId());}
            updateNumericEntry();
        }
        if(b.getId()==View.NO_ID)b.setId(View.generateViewId());
        if(authForm&&b!=authPrimary&&authPrimary!=null&&!numericKeys.isEmpty()){authSecondary=b;authPrimary.setNextFocusDownId(b.getId());b.setNextFocusUpId(authPrimary.isEnabled()?authPrimary.getId():numericKeys.get(10).getId());for(int i=9;i<12;i++)numericKeys.get(i).setNextFocusDownId(authPrimary.isEnabled()?authPrimary.getId():b.getId());}
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,dp(authForm?43:46));p.topMargin=dp(8);root.addView(b,p);return b;
    }
    LinearLayout toolbar(){
        LinearLayout bar=new LinearLayout(this);bar.setOrientation(LinearLayout.HORIZONTAL);root.addView(bar,new LinearLayout.LayoutParams(-1,dp(44)));return bar;
    }
    Button tool(LinearLayout bar,String label,Runnable action){
        Button b=makeButton(label,action);LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(0,-1,1);p.setMargins(dp(3),0,dp(3),0);bar.addView(b,p);return b;
    }
    interface AuthAction{boolean run()throws Exception;}
    Button qualityButton;
    static final class Slot {
        MediaPlayer player;
        boolean output,closed,frames,audioReady;
        Media media;
        Slot(MediaPlayer player){this.player=player;}
        void close(){
            if(closed)return;closed=true;
            try{player.setEventListener(null);}catch(RuntimeException ignored){}
            try{player.stop();}catch(RuntimeException ignored){}
            try{player.detachViews();}catch(RuntimeException ignored){}
            try{player.release();}catch(RuntimeException ignored){}
            if(media!=null){try{media.release();}catch(RuntimeException ignored){}media=null;}
        }
    }
    final Runnable activityRefresh=new Runnable(){
        @Override public void run(){
            if(!visible||stopped||!"activity".equals(screen)||sessionUntil<=System.currentTimeMillis()||viewUntil<=System.currentTimeMillis())return;
            loadOverview(true);
            ui.postDelayed(this,60000L);
        }
    };
    boolean overviewLoading=false;
    String activityType="All events",activityCamera="All cameras",activityDate="All recent";
    static String playbackClock(int milliseconds){
        int seconds=Math.max(0,milliseconds/1000);
        return String.format(Locale.US,"%d:%02d",seconds/60,seconds%60);
    }

    // Implemented by the screen classes that extend this one.
    abstract void showSafeReport();
    abstract void resetAuthFeedback();
    abstract void beginPermissionTrip();
    abstract void openOverlaySettings();
    abstract boolean unlockedScreen();
    abstract void resetIdle();
    abstract void invalidate();
    abstract void expireView();
    abstract void lock(String message);
    abstract void entry(String message);
    abstract void grantAfterPin(long until);
    abstract void selectNumericField(EditText field);
    abstract void updateNumericEntry();
    abstract void addKeypad();
    abstract void hideKeyboard();
    abstract void setCameras(List<VivintClient.Camera> found);
    abstract void openRequested();
    abstract boolean unlocked(String name,String title,String description,boolean scroll);
    abstract void showGrid();
    abstract boolean preferredHd(VivintClient.Camera camera);
    abstract boolean hdAvailable(VivintClient.Camera camera);
    abstract void markHdUnavailable(VivintClient.Camera camera);
    abstract void resetHdChecks();
    abstract void rememberQuality(VivintClient.Camera camera,boolean hd);
    abstract void showSingle(VivintClient.Camera camera,boolean hd);
    abstract void showSingle(VivintClient.Camera camera,boolean hd,boolean audio);
    abstract void showSingle(VivintClient.Camera camera,boolean hd,boolean audio,boolean enableDvr);
    abstract void cancelShiftSeek();
    abstract void commitQueuedShift();
    abstract void liveConnected(VivintClient.Camera camera,boolean hd,int attempt,boolean frameConfirmed);
    abstract void releaseAll();
    abstract void showSettings();
    abstract void showLiveEngineDiagnostics();
    abstract void showClipDiagnostics();
    abstract void showNotificationDiagnostics();
    abstract void loadOverview(boolean force);
    abstract void showActivity();
    abstract void showRecordingRetrievalReport();
    abstract void showEventRecordingReport();
    abstract void showRecordingDiagnostics();
    abstract void showRecordingStatus();
}

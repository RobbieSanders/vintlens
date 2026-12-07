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

public final class MainActivity extends Activity {
    static volatile boolean visible=false;
    private static volatile java.lang.ref.WeakReference<MainActivity> foreground=new java.lang.ref.WeakReference<>(null);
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
        Toast.makeText(a,"VintLens: "+kind,Toast.LENGTH_LONG).show();
        return true;
    }
    private static final int BG=0xff0b1420, PANEL=0xff182635, WHITE=0xfff5f8fc, MUTED=0xffa8bdd0, ACCENT=0xffa3ddff;
    private static final int OVERLAY_PERMISSION=201;
    private int gridPage=0, selectedIndex=0;
    private boolean authForm=false, primaryAdded=false, controlsHidden=false;
    private Button authPrimary,authSecondary;
    private Runnable pinBack;
    private boolean loginEditor;
    private String loginEmail="",loginPassword="";
    private CharSequence authPrimaryLabel;
    private ProgressBar authProgress;
    private final java.util.Map<View,Integer> hiddenAuthViews=new java.util.LinkedHashMap<>();
    private void authFeedback(String message,boolean working){
        status.setText(message);
        if(authProgress!=null)authProgress.setVisibility(working?View.VISIBLE:View.GONE);
        if(authPrimary!=null){
            authPrimary.setText(working?message:authPrimaryLabel);
            authPrimary.setContentDescription(working?message:authPrimaryLabel);
            updateNumericEntry();
        }
        if(!numericFields.isEmpty()){
            if(working){hideKeyboard();for(int i=0;i<root.getChildCount();i++){View v=root.getChildAt(i);if(v==status||v==authProgress)continue;if(!hiddenAuthViews.containsKey(v))hiddenAuthViews.put(v,v.getVisibility());v.setVisibility(View.GONE);}}
            else{for(java.util.Map.Entry<View,Integer> e:hiddenAuthViews.entrySet())e.getKey().setVisibility(e.getValue());hiddenAuthViews.clear();if(!numericKeys.isEmpty())numericKeys.get(0).requestFocus();}
        }
    }
    private void resetAuthFeedback(){
        hiddenAuthViews.clear();
        authPrimary=null;authSecondary=null;authPrimaryLabel=null;authProgress=null;pinBack=null;
    }
    private void addAuthProgress(){
        authProgress=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);
        authProgress.setIndeterminate(true);authProgress.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(ACCENT));
        authProgress.setVisibility(View.GONE);
        root.addView(authProgress,new LinearLayout.LayoutParams(-1,dp(5)));
    }
    private final List<EditText> numericFields=new ArrayList<>();
    private EditText numericTarget;
    private TextView numericEntryLabel;
    private final List<Button> numericKeys=new ArrayList<>();
    private boolean keypadAdded=false;
    private int singleFocus=0;
    private boolean confirmDown=false;
    private TextView audioStatus;
    private int testRequest=0;
    private LinearLayout singleBar;
    private TextView singleHeading;
    private VivintClient.Camera activeCamera;
    private boolean activeHd=true, activeAudio=false;
    private VivintClient.Overview overview;
    private long overviewAt=0;
    private final ArrayList<VivintClient.Camera> allCameras=new ArrayList<>();
    private final Runnable hideControls=()->{
        if("single".equals(this.screen)&&singleBar!=null&&this.singleCanvas!=null){
            singleBar.setVisibility(View.GONE);if(this.shiftControls!=null)this.shiftControls.setVisibility(View.GONE);controlsHidden=true;this.singleCanvas.requestFocus();
        }
    };
    private String singleReturn="grid";
    private long permissionTripUntil=0, ignoreConfirmUntil=0;
    private boolean permissionTrip=false;
    private View singleCanvas;
    private final ArrayList<View> tileButtons=new ArrayList<>();
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private final Handler ui=new Handler(Looper.getMainLooper());
    private final Handler playback=new Handler(Looper.getMainLooper());
    private final List<Slot> players=new ArrayList<>();
    private VideoView recordedVideo;
    private java.io.File privateEventClip;
    private volatile int clipRequest,thumbnailGeneration;
    private final ExecutorService thumbnailWorker=Executors.newFixedThreadPool(2);
    private final android.util.LruCache<String,android.graphics.Bitmap> thumbCache=new android.util.LruCache<String,android.graphics.Bitmap>(6*1024*1024){
        @Override protected int sizeOf(String key,android.graphics.Bitmap b){return b.getAllocationByteCount();}
    };
    private final Map<String,Long> thumbTimes=new HashMap<>();
    private androidx.media3.exoplayer.ExoPlayer streamPlayer;
    private TimeShiftRecorder timeShift;
    private final ExecutorService shiftWorker=Executors.newSingleThreadExecutor();
    private long shiftReportAt,queuedShiftBehind=-1;
    private boolean shiftTouch;
    private ProgressBar shiftLoading;
    private final Runnable commitShiftSeek=this::commitQueuedShift;
    private androidx.media3.exoplayer.ExoPlayer shiftPlayer;
    private FrameLayout liveVideoFrame;
    private androidx.media3.ui.PlayerView shiftView;
    private LinearLayout shiftControls;
    private SeekBar shiftTimeline;
    private TextView shiftStatus,shiftStartLabel,shiftEndLabel;
    private long shiftFirstFrameAt;
    private SeekBar eventTimeline;
    private Button shiftPause,shiftLive,dvrButton;
    private boolean dvrEnabled,followDvrLive;
    private long dvrBufferingSince;
    private String dvrFailure="";
    private long pendingShiftBehind=-1;
    private boolean pendingShiftPause,shiftReplay,shiftUnavailable;
    private int liveEpoch;
    private long gridOpenedAt;
    private final Map<String,String> gridTimings=new LinkedHashMap<>();
    private long liveOpenedAt,liveAttemptAt;
    private boolean shiftStartQueued,liveTimingReported;
    private long shiftStartedAt;
    private boolean recordedEventMode;
    private final ArrayList<ThumbRow> activeThumbnailRows=new ArrayList<>();
    private static final class ThumbRow{
        VivintClient.History event;final ImageView image,placeholder;
        boolean loaded;
        ThumbRow(VivintClient.History e,ImageView v,ImageView placeholder){event=e;image=v;this.placeholder=placeholder;}
        void show(android.graphics.Bitmap bitmap){image.setImageBitmap(bitmap);placeholder.setVisibility(View.GONE);image.setVisibility(View.VISIBLE);loaded=true;}
    }
    private float recordedSpeed=1f;
    private boolean recordedMuted=true;
    private android.media.MediaPlayer recordedPlayer;
    private List<VivintClient.Camera> cameras=new ArrayList<>();
    private LibVLC vlc;
    private SessionVault vault;
    private AlertPreferences alerts;
    private VivintClient pending;
    private LinearLayout root;
    private TextView status;
    private volatile String screen="entry";
    private String targetCamera;
    private volatile boolean motionTestOpen;
    private volatile int generation=0;
    private int videoGeneration=0;
    private boolean busy=false;
    private volatile boolean stopped=false;
    private volatile long sessionUntil=0,viewUntil=0,settingsUntil=0;
    private boolean notificationEntry=false,notificationOnly=false;
    private String settingsCategory="Cameras";
    private BroadcastReceiver screenOff;
    private final Runnable idle=()->{if(alerts.get("idleLock",false)&&!notificationOnly)lock("Camera access locked.");else expireView();};
    private android.app.AlertDialog protectedDialog;
    private void closeProtectedDialog(){
        motionTestOpen=false;
        if(protectedDialog!=null){protectedDialog.dismiss();protectedDialog=null;}
    }
    private final Runnable settingsExpiry=()->{
        if("settings".equals(this.screen)||"changePin".equals(this.screen)||"manage".equals(this.screen)){
            closeProtectedDialog();settingsUntil=0;generation++;busy=false;showGrid();
        }
    };
    private SharedPreferences securityPrefs(){return getSharedPreferences("view_security",MODE_PRIVATE);}
    private String pinMode(){return securityPrefs().getString("mode","balanced");}
    private int pinHours(){return securityPrefs().getInt("hours",168);}
    private boolean sleepLock(){return "strict".equals(pinMode())||securityPrefs().getBoolean("sleep",false);}
    private boolean notificationBypass(){return !"strict".equals(pinMode())&&securityPrefs().getBoolean("notification",true);}
    private long normalGrant(){return vault.rememberedUntil(pinMode(),pinHours());}
    private void receiveIntent(Intent intent){
        targetCamera=AlertService.consume(intent);notificationEntry=targetCamera!=null;
    }

    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        TimeShiftRecorder.clearStale(getCacheDir());
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        java.io.File[] staleClips=new java.io.File(getCacheDir(),"event-clips").listFiles();if(staleClips!=null)for(java.io.File clip:staleClips)if(clip.isFile())clip.delete();
        vault=new SessionVault(this);alerts=new AlertPreferences(this);
        receiveIntent(getIntent());stopped=true;
        screenOff=new BroadcastReceiver(){@Override public void onReceive(Context c,Intent i){
            permissionTrip=false;permissionTripUntil=0;settingsUntil=0;
            if(sleepLock())vault.revokeAccess();
            suspendView();
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }};
        IntentFilter filter=new IntentFilter(Intent.ACTION_SCREEN_OFF);
        if(Build.VERSION.SDK_INT>=33)registerReceiver(screenOff,filter,Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(screenOff,filter);
        if(vault.exists()&&alerts.enabled())AlertService.start(this);
    }
    @Override protected void onNewIntent(Intent intent){
        super.onNewIntent(intent);setIntent(intent);receiveIntent(intent);
        suspendView();
        if(visible){stopped=false;entry("");}
    }
    @Override protected void onResume(){
        super.onResume();visible=true;foreground=new java.lang.ref.WeakReference<>(this);
        boolean returning=permissionTrip&&SystemClock.elapsedRealtime()<=permissionTripUntil&&sessionUntil>System.currentTimeMillis()&&vault.usable();
        permissionTrip=false;permissionTripUntil=0;
        if(returning){stopped=false;showSettings();}
        else if(stopped){stopped=false;entry("");}
        else if(unlockedScreen())resetIdle();
    }
    private void suspendView(){
        invalidate();screen="entry";sessionUntil=0;viewUntil=0;settingsUntil=0;notificationOnly=false;stopped=true;
        FrameLayout blank=new FrameLayout(this);blank.setBackgroundColor(BG);setContentView(blank);
    }
    @Override protected void onPause(){
        visible=false;foreground.clear();ui.removeCallbacks(activityRefresh);
        if(permissionTrip){releaseAll();ui.removeCallbacks(idle);ui.removeCallbacks(settingsExpiry);closeProtectedDialog();}
        else{
            if("strict".equals(pinMode()))vault.revokeAccess();
            targetCamera=null;notificationEntry=false;suspendView();
        }
        super.onPause();
    }
    @Override protected void onStop(){
        super.onStop();stopped=true;
        if(permissionTrip){releaseAll();ui.removeCallbacks(idle);}
        else if(!"entry".equals(screen))suspendView();
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
    private void beginPermissionTrip(){
        permissionTrip=true;permissionTripUntil=SystemClock.elapsedRealtime()+120000L;
    }
    private void openOverlaySettings(){
        beginPermissionTrip();
        try{startActivityForResult(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,Uri.parse("package:"+getPackageName())),OVERLAY_PERMISSION);}
        catch(RuntimeException e){permissionTrip=false;permissionTripUntil=0;status.setText("Overlay permission settings are not available on this TV.");}
    }
    @Override public void onRequestPermissionsResult(int requestCode,String[] permissions,int[] grantResults){
        super.onRequestPermissionsResult(requestCode,permissions,grantResults);
        if(requestCode==100&&alerts.enabled()&&vault.exists())AlertService.start(this);
    }
    @Override protected void onDestroy(){
        invalidate();worker.shutdownNow();thumbnailWorker.shutdownNow();shiftWorker.shutdownNow();ui.removeCallbacksAndMessages(null);
        if(screenOff!=null)try{unregisterReceiver(screenOff);}catch(RuntimeException ignored){}
        super.onDestroy();
    }
    @Override public void onUserInteraction(){
        super.onUserInteraction();
        if(unlockedScreen())resetIdle();
    }
    private boolean unlockedScreen(){
        return sessionUntil>0&&("settingsPin".equals(screen)||"grid".equals(screen)||"single".equals(screen)||"list".equals(screen)||"settings".equals(screen)||"changePin".equals(screen)||"refresh".equals(screen)||"activity".equals(screen)||"manage".equals(screen)||"recordings".equals(screen)||"recorded".equals(screen)||"event".equals(screen));
    }
    private void resetIdle(){
        ui.removeCallbacks(idle);
        long left=Math.min(sessionUntil,viewUntil)-System.currentTimeMillis();
        if(left<=0||!vault.exists()){expireView();return;}
        ui.postDelayed(idle,alerts.get("idleLock",false)?Math.min(left,SecurityPolicy.IDLE_MS):left);
    }
    private void invalidate(){
        loginEmail="";loginPassword="";loginEditor=false;pinBack=null;generation++;busy=false;ui.removeCallbacks(idle);ui.removeCallbacks(settingsExpiry);ui.removeCallbacks(activityRefresh);closeProtectedDialog();releaseAll();
        cameras.clear();allCameras.clear();overview=null;overviewAt=0;thumbCache.evictAll();thumbTimes.clear();
        if(pending!=null){pending.clear();pending=null;}
    }
    private void expireView(){
        boolean exit=notificationOnly;
        invalidate();sessionUntil=0;viewUntil=0;settingsUntil=0;notificationOnly=false;notificationEntry=false;targetCamera=null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if(exit){finish();return;}
        if(!isFinishing()&&!isDestroyed())entry("PIN authorization expired.");
    }
    private void lock(String message){
        permissionTrip=false;permissionTripUntil=0;vault.revokeAccess();
        invalidate();sessionUntil=0;viewUntil=0;settingsUntil=0;notificationOnly=false;notificationEntry=false;targetCamera=null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if(!isFinishing()&&!isDestroyed())entry(message);
    }
    private void entry(String message){
        if(!vault.exists()||!vault.usable()){notificationEntry=false;targetCamera=null;AlertService.stop(this);showLogin(message);return;}
        long normal=normalGrant();
        long alert=notificationEntry&&notificationBypass()?vault.notificationUntil():0;
        if(normal>0||alert>0){
            notificationOnly=normal==0;
            viewUntil=normal>0?normal:Math.min(alert,System.currentTimeMillis()+SecurityPolicy.IDLE_MS);
            sessionUntil=vault.sessionEnd();screen="loading";busy=true;
            page("VintLens","Opening your cameras…",false);addAuthProgress();authProgress.setVisibility(View.VISIBLE);
            int gen=generation;
            worker.execute(()->{
                try{List<VivintClient.Camera> found=vault.cameraInventory(true);
                    ui.post(()->{if(!current(gen))return;setCameras(found);busy=false;openRequested();});
                }catch(Exception e){ui.post(()->{if(!current(gen))return;busy=false;notificationOnly=false;
                    if(vault.exists())showPin(safe(e));else showLogin(safe(e));});}
            });return;
        }
        showPin(message);
    }
    private void grantAfterPin(long until){
        sessionUntil=until;long remembered=normalGrant();
        viewUntil=remembered>0?remembered:until;notificationOnly=false;
    }
    private int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
    private TextView text(String content,int size,int color){
        TextView t=new TextView(this);t.setText(content);t.setTextSize(size);t.setTextColor(color);return t;
    }
    private GradientDrawable shape(int color,int stroke){
        GradientDrawable d=new GradientDrawable();d.setColor(color);d.setCornerRadius(dp(14));d.setStroke(dp(1),stroke);return d;
    }
    private StateListDrawable focusBackground(){
        StateListDrawable d=new StateListDrawable();
        GradientDrawable focused=shape(0xff263b50,ACCENT);focused.setStroke(dp(2),ACCENT);
        d.addState(new int[]{android.R.attr.state_focused},focused);
        d.addState(new int[]{android.R.attr.state_pressed},shape(0xff304b61,ACCENT));
        d.addState(new int[]{},shape(PANEL,0xff2a384c));
        return d;
    }
    private void page(String title,String detail,boolean scroll){
        resetAuthFeedback();authForm=false;primaryAdded=false;numericFields.clear();numericTarget=null;numericKeys.clear();numericEntryLabel=null;keypadAdded=false;
        root=new LinearLayout(this);root.setOrientation(LinearLayout.VERTICAL);
        root.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR,new int[]{0xff142333,BG,0xff080e16}));
        root.setPadding(dp(22),dp(12),dp(22),dp(12));
        if(scroll){ScrollView view=new ScrollView(this);view.setFillViewport(true);view.addView(root);setContentView(view);}
        else setContentView(root);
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
    private GradientDrawable glass(){
        GradientDrawable d=new GradientDrawable(GradientDrawable.Orientation.TL_BR,new int[]{0xff1d3042,0xff142331,0xff101b28});
        d.setCornerRadius(dp(14));d.setStroke(dp(1),0xff34485a);return d;
    }
    private void authPage(String title,String detail,String stage){
        if("pin".equals(screen)||"settingsPin".equals(screen)||"changePin".equals(screen)||"enroll".equals(screen)||"mfa".equals(screen)){
            numericAuthPage(title,detail,stage);return;
        }
        resetAuthFeedback();authForm=true;primaryAdded=false;numericFields.clear();numericTarget=null;numericKeys.clear();numericEntryLabel=null;keypadAdded=false;
        LinearLayout shell=new LinearLayout(this);shell.setOrientation(LinearLayout.HORIZONTAL);shell.setGravity(Gravity.CENTER_VERTICAL);
        shell.setPadding(dp(30),dp(10),dp(30),dp(10));
        shell.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR,new int[]{0xff213648,0xff101c2a,0xff090f18}));
        LinearLayout brand=new LinearLayout(this);brand.setOrientation(LinearLayout.VERTICAL);brand.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams bp=new LinearLayout.LayoutParams(0,-1,0.86f);bp.rightMargin=dp(28);shell.addView(brand,bp);
        ImageView mark=new ImageView(this);mark.setImageResource(R.drawable.ic_security);
        mark.setPadding(dp(10),dp(10),dp(10),dp(10));mark.setBackground(glass());
        brand.addView(mark,new LinearLayout.LayoutParams(dp(64),dp(64)));
        TextView word=text("VintLens",34,WHITE);word.setTypeface(android.graphics.Typeface.create("sans-serif-medium",0));word.setPadding(0,dp(14),0,0);brand.addView(word);
        TextView tagline=text("YOUR HOME. ALWAYS IN VIEW.",11,ACCENT);tagline.setLetterSpacing(.13f);tagline.setPadding(0,dp(9),0,dp(12));brand.addView(tagline);
        brand.addView(text("Private live cameras.\nProtected access.",15,MUTED));
        TextView footer=text("●  Encrypted session  ·  Read-only access",11,ACCENT);footer.setPadding(0,dp(20),0,0);brand.addView(footer);
        ScrollView scroll=new ScrollView(this);scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(false);shell.addView(scroll,new LinearLayout.LayoutParams(0,-1,1.14f));
        root=new LinearLayout(this);root.setOrientation(LinearLayout.VERTICAL);root.setGravity(Gravity.CENTER_VERTICAL);root.setPadding(dp(23),dp(12),dp(23),dp(12));
        root.setBackground(glass());scroll.addView(root,new ScrollView.LayoutParams(-1,-2));
        TextView step=text(stage.toUpperCase(Locale.ROOT),10,ACCENT);step.setLetterSpacing(.13f);root.addView(step);
        TextView heading=text(title,27,WHITE);heading.setTypeface(android.graphics.Typeface.create("sans-serif-medium",0));heading.setPadding(0,dp(3),0,0);root.addView(heading);
        status=text(detail,13,MUTED);status.setPadding(0,dp(5),0,dp(9));root.addView(status);addAuthProgress();
        setContentView(shell);
    }
    private void numericAuthPage(String title,String detail,String stage){
        page(title,stage,false);
        authForm=true;primaryAdded=false;numericFields.clear();numericTarget=null;numericKeys.clear();numericEntryLabel=null;keypadAdded=false;
        ScrollView scroll=new ScrollView(this);scroll.setFillViewport(false);scroll.setVerticalScrollBarEnabled(false);
        root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        LinearLayout center=new LinearLayout(this);center.setOrientation(LinearLayout.VERTICAL);center.setGravity(Gravity.CENTER_HORIZONTAL);
        scroll.addView(center,new ScrollView.LayoutParams(-1,-2));
        LinearLayout form=new LinearLayout(this);form.setOrientation(LinearLayout.VERTICAL);form.setPadding(dp(16),dp(9),dp(16),dp(10));form.setBackground(glass());
        int width=Math.min(dp(400),getResources().getDisplayMetrics().widthPixels-dp(52));
        center.addView(form,new LinearLayout.LayoutParams(width,-2));root=form;
        status=text(detail,13,MUTED);status.setPadding(0,0,0,dp(2));root.addView(status);addAuthProgress();
    }
    private StateListDrawable inputBackground(){
        StateListDrawable d=new StateListDrawable();
        GradientDrawable focused=shape(0xff122233,ACCENT);focused.setStroke(dp(2),ACCENT);
        d.addState(new int[]{android.R.attr.state_focused},focused);
        d.addState(new int[]{android.R.attr.state_selected},shape(0xff203b50,ACCENT));
        d.addState(new int[]{},shape(0xff142435,0xff526a80));return d;
    }
    private StateListDrawable primaryBackground(){
        StateListDrawable d=new StateListDrawable();
        GradientDrawable focused=shape(0xffd8f3ff,0xffffffff);focused.setStroke(dp(2),0xffffffff);
        d.addState(new int[]{-android.R.attr.state_enabled},shape(0xff253646,0xff405468));
        d.addState(new int[]{android.R.attr.state_focused},focused);
        d.addState(new int[]{android.R.attr.state_pressed},shape(0xff8cc5e9,ACCENT));
        d.addState(new int[]{},shape(0xffb0ddf7,0xffb0ddf7));return d;
    }
    private void section(String title){
        TextView t=text(title.toUpperCase(Locale.ROOT),12,ACCENT);
        t.setLetterSpacing(0.12f);t.setPadding(dp(5),dp(14),0,dp(4));root.addView(t);
    }
    private EditText field(String hint,int type){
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
    private Button makeButton(String label,Runnable action){
        Button b=new Button(this);b.setText(label);b.setAllCaps(false);b.setTextSize(14);b.setTextColor(WHITE);b.setTypeface(android.graphics.Typeface.create("sans-serif-medium",0));
        b.setBackground(focusBackground());b.setFocusable(true);b.setPadding(dp(10),dp(4),dp(10),dp(4));
        b.setOnClickListener(v->action.run());return b;
    }
    private void selectNumericField(EditText field){
        numericTarget=field;
        for(EditText item:numericFields)item.setSelected(item==field);
        updateNumericEntry();
    }
    private int numericLimit(EditText field){
        return "mfa".equals(screen)?10:6;
    }
    private void updateNumericEntry(){
        if(numericEntryLabel!=null&&numericTarget!=null)numericEntryLabel.setText(numericTarget.getHint()+" · "+numericTarget.length()+"/"+numericLimit(numericTarget));
        if(authPrimary!=null&&numericTarget!=null&&!"mfa".equals(screen)){
            boolean valid=!busy&&numericTarget.getText().toString().matches("[0-9]{6}");
            authPrimary.setEnabled(valid);
            if(numericKeys.size()==12){
                View down=valid?authPrimary:authSecondary;
                for(int i=9;i<12;i++)numericKeys.get(i).setNextFocusDownId(down==null?View.NO_ID:down.getId());
                if(authSecondary!=null)authSecondary.setNextFocusUpId(valid?authPrimary.getId():numericKeys.get(10).getId());
            }
        }
    }
    private void appendDigit(String digit){
        EditText e=numericTarget;
        if(e==null||busy)return;
        if("Clear".equals(digit)){e.setText("");return;}
        if("⌫".equals(digit)){int n=e.length();if(n>0)e.getText().delete(n-1,n);return;}
        if(digit.matches("[0-9]")&&e.length()<numericLimit(e))e.append(digit);
    }
    private void addKeypad(){
        if(keypadAdded||numericFields.isEmpty())return;
        keypadAdded=true;
        numericEntryLabel=text("",12,ACCENT);numericEntryLabel.setPadding(dp(3),dp(4),0,0);root.addView(numericEntryLabel);
        String[][] keys={{"1","2","3"},{"4","5","6"},{"7","8","9"},{"Clear","0","⌫"}};
        for(String[] line:keys){
            LinearLayout row=new LinearLayout(this);row.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams rp=new LinearLayout.LayoutParams(-1,dp(32));rp.topMargin=dp(4);root.addView(row,rp);
            for(String key:line){
                Button k=makeButton(key,()->appendDigit(key));k.setId(View.generateViewId());k.setTextSize(16);k.setMinHeight(0);k.setMinimumHeight(0);numericKeys.add(k);
                LinearLayout.LayoutParams kp=new LinearLayout.LayoutParams(0,-1,1);kp.setMargins(dp(2),0,dp(2),0);row.addView(k,kp);
            }
        }
        for(int i=0;i<numericKeys.size();i++){
            Button k=numericKeys.get(i);int col=i%3;
            k.setNextFocusLeftId(numericKeys.get(col==0?i:i-1).getId());
            k.setNextFocusRightId(numericKeys.get(col==2?i:i+1).getId());
            k.setNextFocusUpId(i<3?("mfa".equals(screen)?numericFields.get(0).getId():k.getId()):numericKeys.get(i-3).getId());
            if(i+3<numericKeys.size())k.setNextFocusDownId(numericKeys.get(i+3).getId());
        }
        for(int i=0;i<numericFields.size();i++){
            EditText e=numericFields.get(i);e.setNextFocusUpId(numericFields.get(Math.max(0,i-1)).getId());
            e.setNextFocusDownId(i+1<numericFields.size()?numericFields.get(i+1).getId():numericKeys.get(0).getId());
        }
        updateNumericEntry();
    }
    private void hideKeyboard(){
        View focus=getCurrentFocus();
        if(focus!=null){android.view.inputmethod.InputMethodManager im=getSystemService(android.view.inputmethod.InputMethodManager.class);
            if(im!=null)im.hideSoftInputFromWindow(focus.getWindowToken(),0);}
    }
    private Button button(String label,Runnable action){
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
    private LinearLayout toolbar(){
        LinearLayout bar=new LinearLayout(this);bar.setOrientation(LinearLayout.HORIZONTAL);root.addView(bar,new LinearLayout.LayoutParams(-1,dp(44)));return bar;
    }
    private Button tool(LinearLayout bar,String label,Runnable action){
        Button b=makeButton(label,action);LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(0,-1,1);p.setMargins(dp(3),0,dp(3),0);bar.addView(b,p);return b;
    }
    private void showLogin(String message){
        loginEmail="";loginPassword="";loginEditor=false;showLoginForm(message);
    }
    private void showLoginForm(String message){
        screen="login";busy=false;sessionUntil=0;loginEditor=false;
        authPage("Welcome home.",message.isEmpty()?"Sign in to your Vivint account.":message,"Account access");
        Button email=button(loginEmail.isEmpty()?"Enter Vivint email":loginEmail,()->editCredential(false));
        Button password=button(loginPassword.isEmpty()?"Enter Vivint password":"Password entered · Edit",()->editCredential(true));
        Button sign=button("Secure sign in  ›",()->{
            if(busy)return;
            String u=loginEmail.trim(),p=loginPassword;
            if(u.isEmpty()||p.isEmpty()){status.setText("Enter your email and password.");return;}
            loginEmail="";loginPassword="";pending=new VivintClient();VivintClient client=pending;
            runAuth(client,()->client.login(u,p));
        });
        email.setBackground(focusBackground());email.setTextColor(WHITE);
        authPrimary=sign;authPrimaryLabel=sign.getText();sign.setBackground(primaryBackground());sign.setTextColor(0xff102031);
        button("Exit",()->{loginEmail="";loginPassword="";finish();});
        if(loginEmail.isEmpty())email.requestFocus();else if(loginPassword.isEmpty())password.requestFocus();else sign.requestFocus();
    }
    private void editCredential(boolean password){
        if(busy)return;
        screen="login";loginEditor=true;
        page(password?"Enter your Vivint password":"Enter your Vivint email","Press Done when finished.",true);
        EditText entry=field(password?"Vivint password":"Vivint email",InputType.TYPE_CLASS_TEXT|(password?InputType.TYPE_TEXT_VARIATION_PASSWORD:InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS));
        entry.setText(password?loginPassword:loginEmail);entry.setSelection(entry.length());
        entry.setImeOptions(EditorInfo.IME_ACTION_DONE|EditorInfo.IME_FLAG_NO_EXTRACT_UI|EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        Runnable done=()->{if(!loginEditor)return;String value=entry.getText().toString();if(password)loginPassword=value;else loginEmail=value.trim();entry.setText("");hideKeyboard();showLoginForm("");};
        button("Done",done);button("Cancel",()->{entry.setText("");hideKeyboard();showLoginForm("");});
        entry.setOnEditorActionListener((v,action,event)->{if(action==EditorInfo.IME_ACTION_DONE){done.run();return true;}return false;});
        entry.requestFocus();entry.post(()->{if(loginEditor&&entry.hasFocus()){android.view.inputmethod.InputMethodManager im=getSystemService(android.view.inputmethod.InputMethodManager.class);if(im!=null)im.showSoftInput(entry,android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);}});
    }
    private interface AuthAction{boolean run()throws Exception;}
    private String safe(Exception e){
        return e.getClass()==Exception.class&&e.getMessage()!=null?e.getMessage():"Network or device error ("+e.getClass().getSimpleName()+").";
    }
    private boolean current(int g){return g==generation&&visible&&!isFinishing()&&!isDestroyed()&&!stopped;}
    private void runAuth(VivintClient client,AuthAction action){
        if(busy)return;
        busy=true;authFeedback("Connecting to Vivint…",true);
        final int g=generation;
        worker.execute(()->{
            try{
                if(!action.run()){
                    ui.post(()->{if(current(g))showMfa(client);else client.clear();});return;
                }
                List<VivintClient.Camera> found=client.cameras();
                ui.post(()->{
                    if(!current(g)){client.clear();return;}
                    setCameras(found);showEnrollment(client);
                });
            }catch(Exception e){
                client.clear();String error=safe(e);
                ui.post(()->{if(current(g)){pending=null;showLogin(error);}});
            }
        });
    }
    private void showMfa(VivintClient client){
        screen="mfa";busy=false;
        authPage("Verify your identity.","Enter the code from your latest Vivint message.","Two-step verification");
        EditText code=field("Verification code",InputType.TYPE_CLASS_NUMBER|InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        button("Verify",()->{
            if(busy)return;
            String value=code.getText().toString().trim();
            if(!value.matches("[0-9]{4,10}")){status.setText("Enter the numeric verification code.");return;}
            code.setText("");runAuth(client,()->client.verify(value));
        });
        button("Cancel",()->lock(""));code.requestFocus();
    }
    private void pinStep(String title,String detail,String hint,String action,java.util.function.Consumer<String> submit,Runnable back){
        authPage(title,detail,"Protected access");pinBack=back;
        EditText entry=field(hint,InputType.TYPE_CLASS_NUMBER|InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        entry.setFocusable(false);entry.setCursorVisible(false);entry.setClickable(false);
        button(action,()->{if(busy)return;String value=entry.getText().toString();if(!value.matches("[0-9]{6}"))return;entry.setText("");submit.accept(value);});
        button("Back",back);updateNumericEntry();numericKeys.get(0).requestFocus();
    }
    private void showEnrollment(VivintClient client){
        screen="enroll";busy=false;
        pinStep("Create your PIN","Step 1 of 2 · Choose a six-digit security PIN.","New PIN","Continue",
            first->showEnrollmentConfirm(client,first,""),()->lock(""));
    }
    private void showEnrollmentConfirm(VivintClient client,String first,String message){
        screen="enroll";busy=false;
        pinStep("Confirm your PIN",message.isEmpty()?"Step 2 of 2 · Re-enter your six-digit PIN.":message,"Confirm PIN","Activate 30-day session",again->{
            if(!first.equals(again)){showEnrollmentConfirm(client,first,"PINs do not match. Try again.");return;}
            busy=true;pinBack=null;authFeedback("Saving your PIN…",true);int g=generation;
            worker.execute(()->{
                try{
                    if(g!=generation)throw new Exception("Sign-in cancelled.");
                    vault.enroll(client,first);client.clear();long until=vault.checkPin(first);
                    ui.post(()->{if(!current(g))return;pending=null;busy=false;grantAfterPin(until);if(alerts.enabled())AlertService.start(this);openRequested();});
                }catch(Exception e){client.clear();String error=safe(e);ui.post(()->{if(current(g)){pending=null;cameras.clear();entry(error);}});}
            });
        },()->showEnrollment(client));
    }
    private void showPin(String message){
        screen="pin";busy=false;
        authPage("Welcome back.",message.isEmpty()?"Enter your six-digit PIN to unlock live cameras.":message,"Protected access");
        EditText pin=field("Security PIN",InputType.TYPE_CLASS_NUMBER|InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        button("Unlock cameras  ›",()->{
            if(busy)return;
            String value=pin.getText().toString();
            if(!value.matches("[0-9]{6}")){status.setText("Enter your six-digit PIN.");return;}
            pin.setText("");busy=true;authFeedback("Checking PIN…",true);
            int g=generation;
            worker.execute(()->{
                try{
                    long until=vault.checkPin(value);
                    ui.post(()->{if(current(g)&&"pin".equals(screen))authFeedback("PIN accepted · Loading cameras…",true);});
                    List<VivintClient.Camera> found=vault.cameraInventory(true);
                    ui.post(()->{
                        if(!current(g))return;
                        setCameras(found);grantAfterPin(until);busy=false;
                        if(alerts.enabled())AlertService.start(this);
                        openRequested();
                    });
                }catch(Exception e){
                    String error=safe(e);
                    ui.post(()->{
                        if(!current(g))return;
                        if(!vault.exists()){AlertService.stop(this);showLogin(error);}
                        else showPin(error);
                    });
                }
            });
        });
        button("Sign out / Forgot PIN",this::confirmSignOut);
        button("Exit",this::finish);pin.setFocusable(false);pin.setCursorVisible(false);if(!numericKeys.isEmpty())numericKeys.get(0).requestFocus();
    }
    private void confirmSignOut(){
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Forget this TV's session?")
            .setMessage("This stops monitoring and requires your Vivint password and verification again. It does not change your Vivint account.")
            .setNegativeButton("Cancel",null).setPositiveButton("Sign out",(d,w)->{
                if("settings".equals(screen)&&settingsUntil<=SystemClock.elapsedRealtime())return;
                invalidate();sessionUntil=0;alerts.put("enabled",false);AlertService.stop(this);vault.clear();new AlertExtras(this).clear();showLogin("Signed out.");
            }).show();
    }
    private String cameraKey(VivintClient.Camera c){return c.key;}
    private SharedPreferences cameraPrefs(){return getSharedPreferences("camera_layout",MODE_PRIVATE);}
    private boolean hidden(VivintClient.Camera c){return cameraPrefs().getBoolean("hidden:"+cameraKey(c),false);}
    private boolean favorite(VivintClient.Camera c){return cameraPrefs().getBoolean("favorite:"+cameraKey(c),false);}
    private void setCameras(List<VivintClient.Camera> found){
        allCameras.clear();allCameras.addAll(found);applyLayout();
        String last=cameraPrefs().getString("lastCamera","");
        for(int i=0;i<cameras.size();i++)if(last.equals(cameras.get(i).key)){selectedIndex=i;gridPage=i/capacity();break;}
    }
    private void applyLayout(){
        allCameras.sort(Comparator.comparingInt((VivintClient.Camera c)->favorite(c)?0:1)
            .thenComparingInt(c->cameraPrefs().getInt("order:"+cameraKey(c),Integer.MAX_VALUE)));
        cameras=new ArrayList<>();
        for(VivintClient.Camera c:allCameras)if(!hidden(c))cameras.add(c);
    }
    private int capacity(){
        return alerts.get("lowMemory",false)||cameraPrefs().getInt("layout",4)==1?1:4;
    }
    private void showManage(){
        if(settingsUntil<=SystemClock.elapsedRealtime()){settingsCategory="Cameras";verifySettings();return;}
        if(!unlocked("manage","Camera organization","Favorite cameras appear first. Hidden cameras remain available in All cameras.",true))return;
        ui.removeCallbacks(settingsExpiry);ui.postDelayed(settingsExpiry,Math.max(1,settingsUntil-SystemClock.elapsedRealtime()));
        section("Dashboard layout");
        LinearLayout layouts=toolbar();
        tool(layouts,capacity()==1?"● Focus":"Focus",()->{cameraPrefs().edit().putInt("layout",1).apply();gridPage=0;showManage();});
        tool(layouts,capacity()==4?"● Quad":"Quad",()->{cameraPrefs().edit().putInt("layout",4).apply();gridPage=0;showManage();});
        section("Your cameras");
        for(int i=0;i<allCameras.size();i++){
            final int index=i;VivintClient.Camera camera=allCameras.get(i);
            root.addView(text(camera.name,17,WHITE));
            LinearLayout bar=toolbar();
            tool(bar,favorite(camera)?"★ Favorite":"☆ Favorite",()->{cameraPrefs().edit().putBoolean("favorite:"+cameraKey(camera),!favorite(camera)).apply();applyLayout();showManage();});
            tool(bar,hidden(camera)?"Show":"Hide",()->{cameraPrefs().edit().putBoolean("hidden:"+cameraKey(camera),!hidden(camera)).apply();applyLayout();showManage();});
            Button up=tool(bar,"↑ Move",()->moveCamera(index,-1));up.setEnabled(i>0);
            Button down=tool(bar,"↓ Move",()->moveCamera(index,1));down.setEnabled(i+1<allCameras.size());
        }
        button("Done",this::showGrid);
    }
    private void moveCamera(int index,int delta){
        int other=index+delta;if(other<0||other>=allCameras.size())return;
        if(favorite(allCameras.get(index))!=favorite(allCameras.get(other))){status.setText("Reorder within the same favorite group.");return;}
        Collections.swap(allCameras,index,other);
        SharedPreferences.Editor edit=cameraPrefs().edit();
        for(int i=0;i<allCameras.size();i++)edit.putInt("order:"+cameraKey(allCameras.get(i)),i);
        edit.apply();applyLayout();showManage();
    }
    private void openRequested(){
        String requested=targetCamera;targetCamera=null;
        if(requested!=null)for(VivintClient.Camera c:allCameras)if(requested.equals(c.name)){singleReturn=notificationEntry?"exit":"grid";showSingle(c,preferredHd(c));return;}
        if(notificationOnly){notificationOnly=false;sessionUntil=0;viewUntil=0;showPin("Camera not found. Unlock to view all cameras.");return;}
        notificationEntry=false;showGrid();
    }
    private boolean unlocked(String name,String title,String description,boolean scroll){
        if(sessionUntil<=System.currentTimeMillis()||viewUntil<=System.currentTimeMillis()||!vault.exists()){expireView();return false;}
        if(notificationOnly&&!"single".equals(name)){finish();return false;}
        releaseAll();screen=name;busy=false;page(title,description,scroll);
        if(!"activity".equals(name))ui.removeCallbacks(activityRefresh);
        if(!"settings".equals(name)&&!"manage".equals(name)&&!"changePin".equals(name))ui.removeCallbacks(settingsExpiry);
        if(securityPrefs().getBoolean("keepAwake",true)&&("grid".equals(name)||"single".equals(name)||"recorded".equals(name)))getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        resetIdle();
        return true;
    }
    private int pages(){return Math.max(1,(cameras.size()+capacity()-1)/capacity());}
    private void changePage(int delta){
        int next=gridPage+delta;if(next<0||next>=pages())return;
        gridPage=next;selectedIndex=gridPage*capacity();showGrid();
    }
    private void showGrid(){
        gridPage=Math.max(0,Math.min(gridPage,pages()-1));
        if(!unlocked("grid","VintLens",cameras.size()+" cameras"+(overview==null?"":"  ·  "+overview.arm+" (last checked)")+(pages()>1?"  ·  Page "+(gridPage+1)+" of "+pages():""),false))return;
        gridOpenedAt=SystemClock.elapsedRealtime();gridTimings.clear();
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("gridTiming","Connecting dashboard cameras").apply();
        LinearLayout bar=toolbar();
        Button list=tool(bar,"All cameras",this::showList);
        tool(bar,"Activity",this::showActivity);
        tool(bar,"Settings",this::showSettings);
        tool(bar,"Lock",()->lock("Camera access locked."));
        if(pages()>1){
            Button previous=tool(bar,"‹ Previous",()->changePage(-1));previous.setEnabled(gridPage>0);previous.setFocusable(gridPage>0);
            Button next=tool(bar,"Next ›",()->changePage(1));next.setEnabled(gridPage+1<pages());next.setFocusable(gridPage+1<pages());
        }
        LinearLayout grid=new LinearLayout(this);grid.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams gp=new LinearLayout.LayoutParams(-1,0,1);gp.topMargin=dp(9);root.addView(grid,gp);
        tileButtons.clear();
        final int id=videoGeneration;
        int columns=capacity()==1?1:2;
        int rows=capacity()==1?1:2;
        for(int row=0;row<rows;row++){
            LinearLayout line=new LinearLayout(this);line.setOrientation(LinearLayout.HORIZONTAL);
            grid.addView(line,new LinearLayout.LayoutParams(-1,0,1));
            for(int col=0;col<columns;col++){
                int local=row*columns+col,index=gridPage*capacity()+local;
                LinearLayout tile=new LinearLayout(this);tile.setOrientation(LinearLayout.VERTICAL);tile.setPadding(dp(6),dp(5),dp(6),dp(6));
                tile.setBackground(glass());
                LinearLayout.LayoutParams tp=new LinearLayout.LayoutParams(0,-1,1);tp.setMargins(dp(4),dp(4),dp(4),dp(4));line.addView(tile,tp);
                if(index>=cameras.size()){
                    TextView empty=text("No additional camera",14,MUTED);empty.setGravity(Gravity.CENTER);
                    tile.addView(empty,new LinearLayout.LayoutParams(-1,-1));continue;
                }
                VivintClient.Camera camera=cameras.get(index);
                FrameLayout frame=new FrameLayout(this);frame.setBackgroundColor(Color.BLACK);
                tile.addView(frame,new LinearLayout.LayoutParams(-1,0,1));
                VLCVideoLayout layout=new VLCVideoLayout(this);layout.setFocusable(false);layout.setFocusableInTouchMode(false);layout.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
                frame.addView(layout,new FrameLayout.LayoutParams(-1,-1));
                TextView name=text((favorite(camera)?"★  ":"")+camera.name,15,WHITE);
                name.setPadding(dp(9),0,dp(8),0);name.setGravity(Gravity.CENTER_VERTICAL);name.setSingleLine(true);
                tile.addView(name,new LinearLayout.LayoutParams(-1,dp(28)));
                TextView caption=text("Connecting…",13,WHITE);caption.setGravity(Gravity.CENTER);caption.setBackgroundColor(0x990c1620);caption.setVisibility(View.VISIBLE);caption.setFocusable(false);frame.addView(caption,new FrameLayout.LayoutParams(-1,dp(30),Gravity.CENTER));
                tile.setId(View.generateViewId());tile.setFocusable(true);tile.setClickable(true);
                tile.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
                tile.setContentDescription(camera.name+" camera");tile.setOnClickListener(view->openFromGrid(index));
                tile.setOnLongClickListener(view->{cameraOptions(camera,index);return true;});
                tileButtons.add(tile);frame.setFocusable(false);
                tile.setOnFocusChangeListener((view,focused)->{
                    GradientDrawable border=shape(focused?0xff263e50:0xff101823,focused?ACCENT:0xff29394a);
                    border.setStroke(dp(focused?3:1),focused?ACCENT:0xff29394a);tile.setBackground(border);
                    if(focused){selectedIndex=index;cameraPrefs().edit().putString("lastCamera",camera.key).apply();}
                });
                playback.postDelayed(()->{
                    if(videoGeneration==id&&"grid".equals(screen))start(camera,false,layout,caption);
                },local*300L);
            }
        }
        for(int i=0;i<tileButtons.size();i++){
            View b=tileButtons.get(i);
            if(columns==2&&i%2==0&&i+1<tileButtons.size())b.setNextFocusRightId(tileButtons.get(i+1).getId());
            if(i%2==1)b.setNextFocusLeftId(tileButtons.get(i-1).getId());
            if(i+2<tileButtons.size())b.setNextFocusDownId(tileButtons.get(i+2).getId());
            if(i>=2)b.setNextFocusUpId(tileButtons.get(i-2).getId());
            else{if(list.getId()==View.NO_ID)list.setId(View.generateViewId());b.setNextFocusUpId(list.getId());}
        }
        if(!tileButtons.isEmpty()){
            int focus=Math.max(0,Math.min(selectedIndex-gridPage*capacity(),tileButtons.size()-1));tileButtons.get(focus).requestFocus();
        }else list.requestFocus();
        loadOverview(false);
    }
    private void cameraOptions(VivintClient.Camera camera,int index){
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle(camera.name)
            .setItems(new String[]{"Open HD","Open SD","Refresh camera dashboard"},(dialog,which)->{
                if(which==2){refreshCameras();return;}
                selectedIndex=index;singleReturn="grid";rememberQuality(camera,which==0);showSingle(camera,which==0);
            }).setNegativeButton("Cancel",null).show();
    }
    private void openFromGrid(int index){
        if(!"grid".equals(screen)||index<0||index>=cameras.size()||SystemClock.uptimeMillis()<ignoreConfirmUntil)return;
        selectedIndex=index;singleReturn="grid";VivintClient.Camera camera=cameras.get(index);showSingle(camera,preferredHd(camera));
    }
    private void showList(){
        if(!unlocked("list","All cameras",allCameras.size()+" cameras · Select a camera to view live",false))return;
        LinearLayout bar=toolbar();
        Button back=tool(bar,"‹ Dashboard",this::showGrid);
        tool(bar,"Refresh",this::refreshCameras);tool(bar,"Settings",this::showSettings);tool(bar,"Lock",()->lock("Camera access locked."));
        ScrollView scroll=new ScrollView(this);scroll.setFillViewport(false);
        LinearLayout.LayoutParams sp=new LinearLayout.LayoutParams(-1,0,1);sp.topMargin=dp(10);root.addView(scroll,sp);
        LinearLayout catalog=new LinearLayout(this);catalog.setOrientation(LinearLayout.VERTICAL);scroll.addView(catalog,new ScrollView.LayoutParams(-1,-2));
        ArrayList<View> cards=new ArrayList<>();
        for(int i=0;i<allCameras.size();i+=2){
            LinearLayout row=new LinearLayout(this);catalog.addView(row,new LinearLayout.LayoutParams(-1,dp(104)));
            for(int j=i;j<Math.min(i+2,allCameras.size());j++){
                VivintClient.Camera c=allCameras.get(j);
                LinearLayout tile=new LinearLayout(this);tile.setOrientation(LinearLayout.HORIZONTAL);tile.setGravity(Gravity.CENTER_VERTICAL);
                tile.setPadding(dp(16),dp(10),dp(16),dp(10));tile.setBackground(focusBackground());
                tile.setFocusable(true);tile.setClickable(true);tile.setId(View.generateViewId());tile.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
                LinearLayout.LayoutParams cp=new LinearLayout.LayoutParams(0,-1,1);cp.setMargins(dp(4),dp(4),dp(4),dp(4));row.addView(tile,cp);
                ImageView icon=new ImageView(this);icon.setImageResource(R.drawable.ic_security);icon.setPadding(dp(8),dp(8),dp(8),dp(8));icon.setBackground(glass());
                LinearLayout.LayoutParams ip=new LinearLayout.LayoutParams(dp(48),dp(48));ip.rightMargin=dp(14);tile.addView(icon,ip);
                LinearLayout info=new LinearLayout(this);info.setOrientation(LinearLayout.VERTICAL);tile.addView(info,new LinearLayout.LayoutParams(0,-2,1));
                TextView name=text((favorite(c)?"★  ":"")+c.name,19,WHITE);name.setSingleLine(true);name.setEllipsize(android.text.TextUtils.TruncateAt.END);info.addView(name);
                info.addView(text(hidden(c)?"Hidden from dashboard · View live":"View live",12,MUTED));
                tile.addView(text("›",25,ACCENT));tile.setContentDescription(c.name+" camera. View live.");
                tile.setOnClickListener(view->{
                    int index=cameras.indexOf(c);if(index>=0){selectedIndex=index;gridPage=index/capacity();}
                    cameraPrefs().edit().putString("lastCamera",c.key).apply();singleReturn="list";showSingle(c,preferredHd(c));
                });
                cards.add(tile);
            }
            if(i+1>=allCameras.size())row.addView(new View(this),new LinearLayout.LayoutParams(0,-1,1));
        }
        back.setId(View.generateViewId());
        for(int i=0;i<cards.size();i++){
            View tile=cards.get(i);
            if(i%2==0&&i+1<cards.size())tile.setNextFocusRightId(cards.get(i+1).getId());
            if(i%2==1)tile.setNextFocusLeftId(cards.get(i-1).getId());
            if(i+2<cards.size())tile.setNextFocusDownId(cards.get(i+2).getId());
            tile.setNextFocusUpId(i>=2?cards.get(i-2).getId():back.getId());
        }
        if(!cards.isEmpty())cards.get(0).requestFocus();else back.requestFocus();
    }
    private void refreshCameras(){
        if(busy||!unlocked("refresh","Refreshing cameras","Checking your Vivint account for new cameras…",true))return;
        busy=true;int g=generation;
        button("Cancel",()->{generation++;busy=false;showGrid();});
        worker.execute(()->{
            try{
                List<VivintClient.Camera> found=vault.cameraInventory(true);
                ui.post(()->{
                    if(!current(g)||!"refresh".equals(screen))return;
                    setCameras(found);gridPage=0;selectedIndex=0;busy=false;showGrid();
                });
            }catch(Exception e){
                String error=safe(e);
                ui.post(()->{
                    if(!current(g)||!"refresh".equals(screen))return;
                    busy=false;
                    if(!vault.exists()){lock(error);return;}
                    status.setText(error);
                    button("Try again",this::refreshCameras);
                });
            }
        });
    }
    private void leaveSingle(){
        if("exit".equals(singleReturn)||notificationOnly){finish();return;}
        if("list".equals(singleReturn))showList();else showGrid();
    }
    private boolean preferredHd(VivintClient.Camera camera){
        return getPreferences(MODE_PRIVATE).getBoolean("singleHD43:"+camera.key,false);
    }
    private void rememberQuality(VivintClient.Camera camera,boolean hd){
        getPreferences(MODE_PRIVATE).edit().putBoolean("singleHD43:"+camera.key,hd).apply();
    }
    private Button qualityButton;
    private void showSingle(VivintClient.Camera camera,boolean hd){singleFocus=0;showSingle(camera,hd,false);}
    private void showSingle(VivintClient.Camera camera,boolean hd,boolean audio){
        showSingle(camera,hd,audio,false);
    }
    private void showSingle(VivintClient.Camera camera,boolean hd,boolean audio,boolean enableDvr){
        if(!unlocked("single",camera.name,"Connecting to live camera…",false))return;
        activeCamera=camera;activeHd=hd;activeAudio=audio;dvrEnabled=enableDvr&&!notificationOnly;controlsHidden=false;
        liveOpenedAt=SystemClock.elapsedRealtime();liveTimingReported=false;
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("liveTiming","Connecting to live camera").apply();
        ignoreConfirmUntil=SystemClock.uptimeMillis()+250;
        LinearLayout bar=new LinearLayout(this);bar.setOrientation(LinearLayout.HORIZONTAL);bar.setPadding(dp(4),dp(4),dp(4),dp(4));bar.setBackground(glass());singleBar=bar;
        Button prev=tool(bar,"‹ Prev",()->stepCamera(-1));prev.setEnabled(!notificationOnly);prev.setFocusable(!notificationOnly);prev.setContentDescription("Previous camera");
        Button next=tool(bar,"Next ›",()->stepCamera(1));next.setEnabled(!notificationOnly);next.setFocusable(!notificationOnly);next.setContentDescription("Next camera");
        qualityButton=tool(bar,hd?"HD":"SD",()->{boolean nextHd=!activeHd;rememberQuality(camera,nextHd);showSingle(camera,nextHd,activeAudio,dvrEnabled);});
        tool(bar,audio?"Mute":"Audio",()->{if(dvrEnabled){status.setText("DVR is muted. Turn DVR off to use live audio.");return;}showSingle(camera,activeHd,!activeAudio,false);});
        if(!notificationOnly)dvrButton=tool(bar,dvrEnabled?"DVR: On":"DVR: Off",this::toggleLocalDvr);
        tool(bar,"More",()->showLiveOptions(camera));
        audioStatus=status;
        FrameLayout frame=new FrameLayout(this);frame.setBackgroundColor(Color.BLACK);frame.setFocusable(false);frame.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        frame.setContentDescription(camera.name+" live video");
        VLCVideoLayout layout=new VLCVideoLayout(this);layout.setFocusable(false);layout.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        liveVideoFrame=new FrameLayout(this);frame.addView(liveVideoFrame,new FrameLayout.LayoutParams(-1,-1));liveVideoFrame.addView(layout,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
        boolean floating=securityPrefs().getBoolean("floatingControls",false);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,0,1);p.topMargin=dp(4);root.addView(frame,p);
        if(floating){
            FrameLayout.LayoutParams controls=new FrameLayout.LayoutParams(-1,dp(56),Gravity.BOTTOM);controls.setMargins(dp(12),0,dp(12),dp(12));frame.addView(bar,controls);
        }else{
            LinearLayout.LayoutParams controls=new LinearLayout.LayoutParams(-1,dp(50));controls.topMargin=dp(5);root.addView(bar,controls);
        }
        singleCanvas=frame;singleHeading=status;
        if(!notificationOnly)attachTimeShiftControls(camera,frame,bar,floating);
        for(int i=0;i<bar.getChildCount();i++){
            View child=bar.getChildAt(i);child.setId(View.generateViewId());final int index=i;
            child.setOnFocusChangeListener((v,focused)->{if(focused)singleFocus=index;});
        }
        for(int offset=0;offset<bar.getChildCount();offset++){
            View child=bar.getChildAt((Math.min(singleFocus,bar.getChildCount()-1)+offset)%bar.getChildCount());
            if(child.isEnabled()&&child.isFocusable()){child.requestFocus();break;}
        }
        updateDvrUi();
        final int id=videoGeneration,epoch=liveEpoch;
        playback.post(()->{
            if(id==videoGeneration&&epoch==liveEpoch&&"single".equals(screen)&&!shiftReplay){if(dvrEnabled)beginTimeShift(camera);else start(camera,hd,layout,status,0,audio);}
        });
    }
    private void toggleLocalDvr(){
        if(!"single".equals(screen)||notificationOnly||activeCamera==null)return;
        if(dvrEnabled){leaveDvr("");return;}
        dvrEnabled=true;dvrFailure="";shiftUnavailable=false;followDvrLive=true;
        updateDvrUi();status.setText("Starting DVR · Waiting for recorded video…");
        int id=videoGeneration;
        playback.postDelayed(()->{if(id==videoGeneration&&dvrEnabled&&timeShift==null)beginTimeShift(activeCamera);},100L);
    }
    private void updateDvrUi(){
        if(dvrButton==null)return;
        boolean ready=dvrEnabled&&timeShift!=null&&timeShift.ready()&&shiftPlayer!=null&&shiftPlayer.isCurrentMediaItemSeekable()&&shiftPlayer.getDuration()>0;
        if(!ready&&shiftControls!=null&&shiftControls.hasFocus())dvrButton.requestFocus();
        String label=dvrEnabled?(ready?"DVR: On":"DVR: Starting"):dvrFailure.isEmpty()?"DVR: Off":"DVR: Retry";
        if(!label.contentEquals(dvrButton.getText()))dvrButton.setText(label);
        if(shiftControls!=null){
            int visibility=dvrEnabled||!dvrFailure.isEmpty()?View.VISIBLE:View.GONE;
            if(shiftControls.getVisibility()!=visibility)shiftControls.setVisibility(visibility);
            if(shiftTimeline!=null){shiftTimeline.setVisibility(ready?View.VISIBLE:View.GONE);((View)shiftStartLabel.getParent()).setVisibility(ready?View.VISIBLE:View.GONE);((View)shiftPause.getParent()).setVisibility(ready?View.VISIBLE:View.GONE);}
        }
    }
    private void showLiveOptions(VivintClient.Camera camera){
        if(!"single".equals(screen)||activeCamera!=camera)return;
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Camera options")
            .setItems(new String[]{"Reconnect"},(d,i)->{
                if("single".equals(screen)&&activeCamera==camera)showSingle(camera,activeHd,activeAudio,dvrEnabled);
            }).setNegativeButton("Cancel",null).show();
    }
    private int bufferMinutes(){
        int value=securityPrefs().getInt("dvrRetention44",5);
        return value==5||value==10||value==15||value==30||value==60?value:5;
    }
    private void chooseBufferDuration(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        int[] minutes={5,10,15,30,60};String[] labels={"5 minutes","10 minutes","15 minutes","30 minutes","60 minutes"};
        int selected=0;for(int i=0;i<minutes.length;i++)if(minutes[i]==bufferMinutes())selected=i;
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Local DVR retention")
            .setSingleChoiceItems(labels,selected,(d,i)->{
                if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){securityPrefs().edit().putInt("dvrRetention44",minutes[i]).apply();d.dismiss();showSettings();}else d.dismiss();
            }).setNegativeButton("Cancel",null).show();
    }
    private String wallClock(long time){return time>0?android.text.format.DateFormat.format("h:mm:ss a",time).toString():"--:--";}
    private void transportIcon(Button button,int icon,String label){
        android.graphics.drawable.Drawable drawable=getDrawable(icon);if(drawable!=null){drawable.setBounds(0,0,dp(20),dp(20));button.setCompoundDrawables(drawable,null,null,null);button.setCompoundDrawablePadding(dp(5));}
        button.setText(label);button.setGravity(Gravity.CENTER);button.setContentDescription(label);
    }
    private void playIcon(Button button,boolean playing){String label=playing?"Pause":"Play";if(label.equals(button.getTag()))return;button.setCompoundDrawables(null,null,null,null);button.setText(playing?"Ⅱ":"▶");button.setTextSize(22);button.setGravity(Gravity.CENTER);button.setContentDescription(label);button.setTag(label);}
    private void attachTimeShiftControls(VivintClient.Camera camera,FrameLayout frame,LinearLayout mainBar,boolean floating){
        shiftControls=new LinearLayout(this);shiftControls.setOrientation(LinearLayout.VERTICAL);shiftControls.setPadding(dp(8),dp(4),dp(8),dp(5));shiftControls.setBackground(glass());
        LinearLayout labels=new LinearLayout(this);labels.setGravity(Gravity.CENTER_VERTICAL);
        shiftStatus=text("LIVE",13,ACCENT);labels.addView(shiftStatus,new LinearLayout.LayoutParams(0,-2,1));
        shiftControls.addView(labels);
        shiftTimeline=new SeekBar(this);shiftTimeline.setId(View.generateViewId());shiftTimeline.setMax(1);shiftTimeline.setProgress(1);shiftTimeline.setEnabled(false);shiftTimeline.setFocusable(true);shiftTimeline.setKeyProgressIncrement(10000);shiftTimeline.setContentDescription("Live rewind timeline");
        shiftTimeline.setBackground(focusBackground());shiftTimeline.setPadding(dp(12),0,dp(12),0);
        shiftControls.addView(shiftTimeline,new LinearLayout.LayoutParams(-1,dp(32)));
        LinearLayout times=new LinearLayout(this);times.setGravity(Gravity.CENTER_VERTICAL);shiftStartLabel=text("--:--",12,MUTED);times.addView(shiftStartLabel,new LinearLayout.LayoutParams(0,-2,1));shiftEndLabel=text("LIVE",12,WHITE);times.addView(shiftEndLabel);shiftControls.addView(times);
        LinearLayout row=new LinearLayout(this);row.setOrientation(LinearLayout.HORIZONTAL);shiftControls.addView(row,new LinearLayout.LayoutParams(-1,dp(39)));
        shiftPause=tool(row,"Pause",()->{
            if(shiftPlayer!=null){if(shiftPlayer.getPlayWhenReady()){followDvrLive=false;shiftPlayer.pause();}else shiftPlayer.play();updateShiftControls();}
        });
        shiftLive=tool(row,"Go live",this::returnToLive);
        playIcon(shiftPause,true);
        for(Button button:new Button[]{shiftPause,shiftLive}){button.setId(View.generateViewId());button.setEnabled(false);}
        shiftControls.setVisibility(View.GONE);
        if(floating){
            FrameLayout.LayoutParams p=new FrameLayout.LayoutParams(-1,-2,Gravity.BOTTOM);p.setMargins(dp(12),0,dp(12),dp(72));frame.addView(shiftControls,p);
        }else{
            int index=root.indexOfChild(mainBar);
            root.addView(shiftControls,index<0?root.getChildCount():index,new LinearLayout.LayoutParams(-1,-2));
        }
        shiftTimeline.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener(){
            public void onProgressChanged(SeekBar b,int value,boolean user){
                if(!user||timeShift==null||!timeShift.ready())return;
                queuedShiftBehind=Math.max(0L,(long)b.getMax()-value);
                shiftStatus.setText("Seeking · "+wallClock(shiftWindowStart()+value));
                playback.removeCallbacks(commitShiftSeek);
                if(!shiftTouch)playback.postDelayed(commitShiftSeek,180L);
            }
            public void onStartTrackingTouch(SeekBar b){shiftTouch=true;playback.removeCallbacks(commitShiftSeek);}
            public void onStopTrackingTouch(SeekBar b){shiftTouch=false;commitQueuedShift();}
        });
    }
    private void cancelShiftSeek(){playback.removeCallbacks(commitShiftSeek);queuedShiftBehind=-1;shiftTouch=false;}
    private void commitQueuedShift(){
        long behind=queuedShiftBehind;queuedShiftBehind=-1;
        if(behind<0||!dvrEnabled||timeShift==null||!timeShift.ready()||!"single".equals(screen))return;
        if(behind<=500L)returnToLive();else requestReplay(behind,false);
    }
    private void liveConnected(VivintClient.Camera camera,boolean hd,int attempt,boolean frameConfirmed){
        if(!"single".equals(screen)||shiftReplay)return;
        long now=SystemClock.elapsedRealtime();
        if(!liveTimingReported){
            liveTimingReported=true;
            getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("liveTiming",
                (frameConfirmed?"First displayed frame observed":"Video output ready (frame timing unavailable)")+
                ": "+Math.max(0,now-liveOpenedAt)+" ms · Current connection: "+Math.max(0,now-liveAttemptAt)+" ms · "+
                (hd?"HD":"SD")+" · Attempt "+(attempt+1)+" · Network cache "+(attempt==0?500:1000)+" ms").apply();
        }
    }
    private void beginTimeShift(VivintClient.Camera camera){
        if(!dvrEnabled||shiftControls==null||notificationOnly||timeShift!=null||camera==null)return;
        VivintClient.Stream source=selectStream(camera,activeHd);
        if(source==null){leaveDvr("No compatible camera stream");return;}
        stopLiveVideo();
        shiftReplay=true;followDvrLive=true;shiftStartedAt=SystemClock.elapsedRealtime();shiftFirstFrameAt=0;dvrBufferingSince=0;
        status.setText("Starting DVR · Waiting for recorded video…");
        showShiftSpinner(true);
        try{timeShift=new TimeShiftRecorder(this,source,bufferMinutes());}
        catch(Exception|LinkageError e){leaveDvr("Could not start local recorder");return;}
        final TimeShiftRecorder recorder=timeShift;final int id=videoGeneration;
        shiftReportAt=0;playback.post(()->pollShift(recorder,id));
    }
    private void pollShift(TimeShiftRecorder recorder,int id){
        if(id!=videoGeneration||timeShift!=recorder||!"single".equals(screen)||shiftWorker.isShutdown())return;
        shiftWorker.execute(()->{
            boolean healthy;
            try{healthy=recorder.healthy();}catch(RuntimeException error){healthy=false;}
            final boolean ok=healthy;
            ui.post(()->{
                if(id!=videoGeneration||timeShift!=recorder||!"single".equals(screen))return;
                if(viewUntil<=System.currentTimeMillis()||sessionUntil<=System.currentTimeMillis()||!vault.exists()){expireView();return;}
                long now=SystemClock.elapsedRealtime();
                if(!ok||now-shiftReportAt>=5000L||shiftReportAt==0){
                    shiftReportAt=now;
                    long playerDuration=shiftPlayer==null?0:Math.max(0,shiftPlayer.getDuration());
                    getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("shiftBuffer",recorder.report()+" · Player window: "+playbackClock((int)Math.min(Integer.MAX_VALUE,playerDuration))+" · "+(ok?"Active":"Stopped")).apply();
                }
                if(!ok){leaveDvr(recorder.failureReason());return;}
                if(shiftPlayer==null&&recorder.ready())openContinuousDvr();
                if(timeShift!=recorder)return;
                if(shiftFirstFrameAt==0&&now-shiftStartedAt>35000L){leaveDvr("DVR startup timed out");return;}
                if(shiftPlayer!=null){
                    if(pendingShiftBehind>=0)applyPendingShift();
                    if(shiftPlayer.getPlaybackState()==androidx.media3.common.Player.STATE_ENDED){leaveDvr("DVR stream ended");return;}
                    if(dvrBufferingSince>0&&now-dvrBufferingSince>25000L){leaveDvr("DVR playback stalled");return;}
                }
                updateShiftControls();playback.postDelayed(()->pollShift(recorder,id),1000L);
            });
        });
    }
    private long availableShift(){
        if(timeShift==null||shiftPlayer==null||!shiftPlayer.isCurrentMediaItemSeekable())return 0;
        return Math.max(0,shiftPlayer.getDuration());
    }
    private long behindShift(){
        if(shiftPlayer==null)return 0;
        if(pendingShiftBehind>=0)return pendingShiftBehind;
        return Math.max(0,availableShift()-shiftPlayer.getCurrentPosition());
    }
    private long dvrLivePosition(){
        if(shiftPlayer==null)return 0;
        androidx.media3.common.Timeline timeline=shiftPlayer.getCurrentTimeline();
        if(!timeline.isEmpty()){
            long position=timeline.getWindow(0,new androidx.media3.common.Timeline.Window()).getDefaultPositionMs();
            if(position>=0)return Math.min(availableShift(),position);
        }
        return Math.max(0,availableShift()-6000L);
    }
    private void updateShiftControls(){
        if(shiftTimeline==null||shiftStatus==null)return;
        updateDvrUi();
        long available=availableShift();
        long recorded=timeShift==null?0:timeShift.availableMs();
        boolean ready=dvrEnabled&&available>0&&timeShift!=null&&timeShift.ready();
        if(!dvrEnabled){shiftStatus.setText(dvrFailure.isEmpty()?"":dvrFailure+" · Live restored · Select DVR to retry");return;}
        String amount=playbackClock((int)Math.min(Integer.MAX_VALUE,available));
        String stored=playbackClock((int)Math.min(Integer.MAX_VALUE,recorded));
        int max=(int)Math.max(1,Math.min(Integer.MAX_VALUE,available));
        if(!shiftTouch&&queuedShiftBehind<0){
            if(shiftTimeline.getMax()!=max)shiftTimeline.setMax(max);
            int progress=followDvrLive?max:(int)Math.max(0,max-Math.min(available,behindShift()));
            if(shiftTimeline.getProgress()!=progress)shiftTimeline.setProgress(progress);
        }
        shiftTimeline.setKeyProgressIncrement(10000);shiftTimeline.setEnabled(ready);
        shiftPause.setEnabled(ready);shiftLive.setEnabled(ready);
        playIcon(shiftPause,shiftPlayer==null||shiftPlayer.getPlayWhenReady());
        long start=shiftWindowStart(),end=start>0?start+available:0;
        shiftStartLabel.setText(wallClock(start));shiftEndLabel.setText("LIVE · "+wallClock(end));
        if(shiftTouch||queuedShiftBehind>=0)return;
        if(!ready){shiftStatus.setText("Preparing DVR · "+stored+" recorded / "+bufferMinutes()+" min");return;}
        boolean loading=shiftFirstFrameAt==0||shiftPlayer.getPlaybackState()==androidx.media3.common.Player.STATE_BUFFERING||pendingShiftBehind>=0;
        String state=loading?"Loading":!shiftPlayer.getPlayWhenReady()?"PAUSED":followDvrLive?"LIVE (buffered)":"REPLAY";
        String pos=followDvrLive?"":" · "+wallClock(start+Math.max(0,shiftPlayer.getCurrentPosition()));
        shiftStatus.setText(state+pos+" · "+amount+" available to rewind / "+bufferMinutes()+" min");
    }
    private long shiftWindowStart(){
        if(shiftPlayer!=null){androidx.media3.common.Timeline timeline=shiftPlayer.getCurrentTimeline();if(!timeline.isEmpty()){
            androidx.media3.common.Timeline.Window window=timeline.getWindow(0,new androidx.media3.common.Timeline.Window());if(window.windowStartTimeMs>0)return window.windowStartTimeMs;
        }}
        return timeShift==null?0:timeShift.windowStart();
    }
    private void moveBehind(long delta){
        if(shiftPlayer==null)return;
        long behind=Math.max(0,Math.min(availableShift(),(followDvrLive?0:behindShift())+delta));
        if(behind<=500L)returnToLive();else requestReplay(behind,false);
    }
    private void stopLiveVideo(){
        liveEpoch++;
        for(Slot slot:players)slot.close();players.clear();
        if(vlc!=null){try{vlc.release();}catch(RuntimeException ignored){}vlc=null;}
        if(liveVideoFrame!=null)liveVideoFrame.removeAllViews();
        shiftLoading=null;
    }
    private void showShiftSpinner(boolean show){
        if(liveVideoFrame==null)return;
        if(shiftLoading==null&&show){
            shiftLoading=new ProgressBar(this);shiftLoading.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(ACCENT));shiftLoading.setFocusable(false);
            liveVideoFrame.addView(shiftLoading,new FrameLayout.LayoutParams(dp(38),dp(38),Gravity.CENTER));
        }
        if(shiftLoading!=null)shiftLoading.setVisibility(show?View.VISIBLE:View.GONE);
    }
    @androidx.media3.common.util.UnstableApi
    private void openContinuousDvr(){
        if(!dvrEnabled||timeShift==null||shiftPlayer!=null||liveVideoFrame==null)return;
        try{
            androidx.media3.exoplayer.ExoPlayer player=new androidx.media3.exoplayer.ExoPlayer.Builder(this)
                .setLoadControl(new androidx.media3.exoplayer.DefaultLoadControl.Builder().setBufferDurationsMs(4000,15000,500,1000).build()).build();
            shiftPlayer=player;shiftView=new androidx.media3.ui.PlayerView(this);shiftView.setUseController(false);shiftView.setFocusable(false);shiftView.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);shiftView.setPlayer(player);
            liveVideoFrame.removeAllViews();shiftLoading=null;liveVideoFrame.addView(shiftView,new FrameLayout.LayoutParams(-1,-1));showShiftSpinner(true);
            player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon().setTrackTypeDisabled(androidx.media3.common.C.TRACK_TYPE_AUDIO,true).build());player.setVolume(0);
            player.addListener(new androidx.media3.common.Player.Listener(){
                @Override public void onTimelineChanged(androidx.media3.common.Timeline timeline,int reason){if(shiftPlayer==player){applyPendingShift();updateShiftControls();}}
                @Override public void onPlaybackStateChanged(int state){
                    if(shiftPlayer!=player)return;
                    boolean buffering=state==androidx.media3.common.Player.STATE_BUFFERING;
                    if(buffering&&dvrBufferingSince==0)dvrBufferingSince=SystemClock.elapsedRealtime();else if(!buffering)dvrBufferingSince=0;
                    showShiftSpinner(buffering||shiftFirstFrameAt==0);
                    status.setText(buffering||shiftFirstFrameAt==0?"Loading DVR…":"DVR playback · Muted");
                    updateShiftControls();
                }
                @Override public void onRenderedFirstFrame(){
                    if(shiftPlayer!=player)return;
                    if(shiftFirstFrameAt==0){shiftFirstFrameAt=SystemClock.elapsedRealtime();getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("shiftTiming","Continuous DVR first frame: "+(shiftFirstFrameAt-shiftStartedAt)+" ms").apply();}
                    showShiftSpinner(false);status.setText("DVR playback · Muted");
                }
                @Override public void onPlayerError(androidx.media3.common.PlaybackException error){
                    if(shiftPlayer==player)ui.post(()->{if(shiftPlayer==player)leaveDvr("DVR playback failed ("+error.getErrorCodeName()+")");});
                }
            });
            androidx.media3.common.MediaItem item=new androidx.media3.common.MediaItem.Builder()
                .setUri(Uri.fromFile(timeShift.playlist())).setMimeType(androidx.media3.common.MimeTypes.APPLICATION_M3U8)
                .setLiveConfiguration(new androidx.media3.common.MediaItem.LiveConfiguration.Builder().setTargetOffsetMs(8000L).build()).build();
            player.setMediaItem(item);player.prepare();player.play();
        }catch(RuntimeException|LinkageError e){leaveDvr("Could not initialize DVR playback");}
    }
    private void requestReplay(long behind,boolean pause){
        if(!dvrEnabled||shiftPlayer==null||timeShift==null)return;
        followDvrLive=false;pendingShiftBehind=Math.max(0,behind);pendingShiftPause=pause;
        applyPendingShift();updateShiftControls();
    }
    private void applyPendingShift(){
        if(shiftPlayer==null||pendingShiftBehind<0||availableShift()<=0)return;
        long target=Math.max(0,Math.min(dvrLivePosition(),availableShift()-pendingShiftBehind));
        boolean pause=pendingShiftPause;pendingShiftBehind=-1;
        shiftPlayer.seekTo(target);
        if(pause)shiftPlayer.pause();else shiftPlayer.play();
    }
    private void returnToLive(){
        cancelShiftSeek();
        if(!dvrEnabled||shiftPlayer==null)return;
        pendingShiftBehind=-1;followDvrLive=true;shiftPlayer.seekToDefaultPosition();shiftPlayer.play();updateShiftControls();
    }
    private void leaveDvr(String reason){
        if(!"single".equals(screen)||activeCamera==null)return;
        cancelShiftSeek();dvrEnabled=false;followDvrLive=false;shiftReplay=false;pendingShiftBehind=-1;shiftStartQueued=false;shiftUnavailable=false;dvrFailure=reason==null?"":reason;
        if(shiftPlayer!=null){androidx.media3.exoplayer.ExoPlayer old=shiftPlayer;shiftPlayer=null;if(shiftView!=null)shiftView.setPlayer(null);try{old.release();}catch(RuntimeException ignored){}}
        shiftView=null;shiftLoading=null;
        if(timeShift!=null){TimeShiftRecorder old=timeShift;timeShift=null;old.close();}
        stopLiveVideo();
        if(!dvrFailure.isEmpty())getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("shiftTiming",dvrFailure+" · Falling back to direct live").apply();
        VLCVideoLayout layout=new VLCVideoLayout(this);layout.setFocusable(false);layout.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        liveVideoFrame.addView(layout,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));status.setText("Returning to direct live…");
        liveOpenedAt=SystemClock.elapsedRealtime();liveTimingReported=false;
        updateShiftControls();start(activeCamera,activeHd,layout,status,0,activeAudio);
    }
    private void revealControls(){
        if(singleBar==null)return;
        singleBar.setVisibility(View.VISIBLE);if(shiftControls!=null)shiftControls.setVisibility(View.VISIBLE);controlsHidden=false;
        if(singleBar.getChildCount()>0)singleBar.getChildAt(Math.min(singleFocus,singleBar.getChildCount()-1)).requestFocus();
    }
    private void stepCamera(int delta){
        if(notificationOnly||!"single".equals(screen)||activeCamera==null||allCameras.isEmpty())return;
        int index=allCameras.indexOf(activeCamera);
        int next=(Math.max(0,index)+delta+allCameras.size())%allCameras.size();
        VivintClient.Camera camera=allCameras.get(next);
        int visibleIndex=cameras.indexOf(camera);
        if(visibleIndex>=0){selectedIndex=visibleIndex;gridPage=visibleIndex/capacity();}
        showSingle(camera,preferredHd(camera),false);
    }
    @Override public boolean dispatchKeyEvent(KeyEvent event){
        int code=event.getKeyCode();
        boolean confirm=code==KeyEvent.KEYCODE_DPAD_CENTER||code==KeyEvent.KEYCODE_ENTER||code==KeyEvent.KEYCODE_NUMPAD_ENTER;
        if(authForm&&numericTarget!=null&&!"mfa".equals(screen)&&!numericTarget.isFocusable()&&code>=KeyEvent.KEYCODE_0&&code<=KeyEvent.KEYCODE_9){if(event.getAction()==KeyEvent.ACTION_UP&&!event.isCanceled())appendDigit(String.valueOf(code-KeyEvent.KEYCODE_0));return true;}
        if("single".equals(screen)&&shiftTimeline!=null&&getCurrentFocus()==shiftTimeline&&confirm){
            if(event.getAction()==KeyEvent.ACTION_UP&&!event.isCanceled()&&shiftPause!=null&&shiftPause.isEnabled())shiftPause.performClick();return true;
        }
        if("single".equals(screen)&&shiftTimeline!=null&&(code==KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE||code==KeyEvent.KEYCODE_MEDIA_PLAY||code==KeyEvent.KEYCODE_MEDIA_PAUSE||code==KeyEvent.KEYCODE_MEDIA_REWIND||code==KeyEvent.KEYCODE_MEDIA_FAST_FORWARD)){
            if(event.getAction()==KeyEvent.ACTION_UP&&!event.isCanceled()){
                if(code==KeyEvent.KEYCODE_MEDIA_REWIND)moveBehind(30000L);else if(code==KeyEvent.KEYCODE_MEDIA_FAST_FORWARD)moveBehind(-30000L);
                else if(code==KeyEvent.KEYCODE_MEDIA_PLAY){if(shiftPlayer!=null)shiftPlayer.play();}
                else if(code==KeyEvent.KEYCODE_MEDIA_PAUSE){if(shiftPlayer!=null){followDvrLive=false;shiftPlayer.pause();}}
                else if(shiftPause!=null&&shiftPause.isEnabled())shiftPause.performClick();
            }return true;
        }
        if("recorded".equals(screen)&&eventTimeline!=null&&getCurrentFocus()==eventTimeline&&confirm){
            if(event.getAction()==KeyEvent.ACTION_UP&&!event.isCanceled()){
                if(streamPlayer!=null){if(streamPlayer.getPlayWhenReady())streamPlayer.pause();else{if(streamPlayer.getPlaybackState()==androidx.media3.common.Player.STATE_ENDED)streamPlayer.seekTo(0);streamPlayer.play();}}
                else if(recordedVideo!=null&&recordedPlayer!=null){if(recordedVideo.isPlaying())recordedVideo.pause();else recordedVideo.start();}
            }return true;
        }
        if("recorded".equals(screen)&&(code==KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE||code==KeyEvent.KEYCODE_MEDIA_PLAY||code==KeyEvent.KEYCODE_MEDIA_PAUSE||code==KeyEvent.KEYCODE_MEDIA_REWIND||code==KeyEvent.KEYCODE_MEDIA_FAST_FORWARD)){
            if(event.getAction()==KeyEvent.ACTION_UP&&!event.isCanceled()){
                if(streamPlayer!=null){if(code==KeyEvent.KEYCODE_MEDIA_REWIND)streamPlayer.seekTo(Math.max(0,streamPlayer.getCurrentPosition()-10000));else if(code==KeyEvent.KEYCODE_MEDIA_FAST_FORWARD&&streamPlayer.getDuration()>0)streamPlayer.seekTo(Math.min(streamPlayer.getDuration(),streamPlayer.getCurrentPosition()+10000));else if(code==KeyEvent.KEYCODE_MEDIA_PLAY)streamPlayer.play();else if(code==KeyEvent.KEYCODE_MEDIA_PAUSE)streamPlayer.pause();else if(code==KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE){if(streamPlayer.getPlayWhenReady())streamPlayer.pause();else streamPlayer.play();}}
                else if(recordedVideo!=null&&recordedPlayer!=null){if(code==KeyEvent.KEYCODE_MEDIA_REWIND)seekRecorded(recordedVideo,-10000);else if(code==KeyEvent.KEYCODE_MEDIA_FAST_FORWARD)seekRecorded(recordedVideo,10000);else if(code==KeyEvent.KEYCODE_MEDIA_PLAY)recordedVideo.start();else if(code==KeyEvent.KEYCODE_MEDIA_PAUSE)recordedVideo.pause();else if(recordedVideo.isPlaying())recordedVideo.pause();else recordedVideo.start();}
            }return true;
        }
        if(confirm&&"grid".equals(screen)){
            if(event.getAction()==KeyEvent.ACTION_DOWN){
                if(event.getRepeatCount()>0){
                    if(event.getRepeatCount()==1&&"grid".equals(screen)&&getCurrentFocus()!=null&&getCurrentFocus().isLongClickable()){
                        confirmDown=false;getCurrentFocus().performLongClick();
                    }
                    return true;
                }
                confirmDown=true;
                return true;
            }
            if(event.getAction()==KeyEvent.ACTION_UP){
                boolean valid=confirmDown;confirmDown=false;
                if(!valid||event.isCanceled())return true;
                View focus=getCurrentFocus();
                if("single".equals(screen)&&focus==singleCanvas){revealControls();return true;}
                if(focus!=null&&focus.isEnabled()&&focus.isClickable())focus.performClick();
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }
    private VivintClient.Stream selectStream(VivintClient.Camera camera,boolean hd){
        String wanted=hd?"HD":"SD";
        for(VivintClient.Stream s:camera.streams)if(s.label.startsWith(wanted)&&!s.label.contains("without Opus"))return s;
        for(VivintClient.Stream s:camera.streams)if(s.label.startsWith(wanted))return s;
        return camera.streams.isEmpty()?null:camera.streams.get(0);
    }
    private void reportGridTiming(VivintClient.Camera camera,String message){
        if(!"grid".equals(screen))return;
        gridTimings.put(camera.name,message);
        StringBuilder report=new StringBuilder();for(Map.Entry<String,String> entry:gridTimings.entrySet())report.append(entry.getKey()).append(": ").append(entry.getValue()).append("\n");
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("gridTiming",report.toString()).apply();
    }
    private static final class Slot {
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
    private void start(VivintClient.Camera camera,boolean hd,VLCVideoLayout layout,TextView label){
        start(camera,hd,layout,label,0,false);
    }
    private void reconnect(VivintClient.Camera camera,boolean hd,VLCVideoLayout layout,TextView label,int attempt,boolean audio,int id,Slot slot){
        if(id!=videoGeneration||("single".equals(screen)&&shiftReplay))return;
        final int epoch=liveEpoch;
        if(slot!=null){
            if(slot.closed)return;
            slot.close();players.remove(slot);
        }
        boolean single="single".equals(screen);
        if(attempt>=(single?3:2)){
            if(single)getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("liveTiming","Live video unavailable after "+(attempt+1)+" attempts").apply();
            if(!single)reportGridTiming(camera,"Unavailable after "+(attempt+1)+" attempts");
            label.setText(single?"Video unavailable · Try switching quality":"Unavailable · Open camera to retry");label.setVisibility(View.VISIBLE);return;
        }
        boolean alternate=camera.streams.stream().anyMatch(s->s.label.startsWith(hd?"SD":"HD"));
        boolean nextHd=single&&hd&&attempt==1&&alternate?false:hd;
        label.setText(single?"Reconnecting video · "+(nextHd?"HD":"SD")+"…":"Reconnecting ("+(attempt+2)+"/3)…");label.setVisibility(View.VISIBLE);
        if(!single)reportGridTiming(camera,"Retry "+(attempt+2)+" · "+(SystemClock.elapsedRealtime()-gridOpenedAt)+" ms since dashboard opened");
        ViewGroup container=layout.getParent() instanceof ViewGroup?(ViewGroup)layout.getParent():null;
        VLCVideoLayout fresh=new VLCVideoLayout(this);fresh.setFocusable(false);fresh.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        if(container!=null){container.removeView(layout);container.addView(fresh,0,new FrameLayout.LayoutParams(-1,-1));}
        playback.postDelayed(()->{
            if(id==videoGeneration&&epoch==liveEpoch&&!shiftReplay&&!stopped&&unlockedScreen()){
                if(single){activeHd=nextHd;if(qualityButton!=null)qualityButton.setText(nextHd?"HD":"SD");}
                start(camera,nextHd,container==null?layout:fresh,label,attempt+1,audio);
            }
        },single?350L:500L);
    }
    private void start(VivintClient.Camera camera,boolean hd,VLCVideoLayout layout,TextView label,int attempt,boolean audio){
        VivintClient.Stream stream=selectStream(camera,hd);
        String prefix="single".equals(screen)?camera.name+" · ":"";
        if(stream==null){label.setText(prefix+"Unavailable");label.setVisibility(View.VISIBLE);if("grid".equals(screen))reportGridTiming(camera,"No compatible stream");return;}
        final int id=videoGeneration;
        final boolean single="single".equals(screen);
        final long attemptStarted=SystemClock.elapsedRealtime();
        if(single){liveAttemptAt=attemptStarted;liveTimingReported=false;}else if("grid".equals(screen))reportGridTiming(camera,"Connecting · Attempt "+(attempt+1));
        Slot created=null;
        try{
            if(vlc==null){
                ArrayList<String> opts=new ArrayList<>();
                opts.add("--quiet");
                opts.add("--network-caching=1000");opts.add("--no-video-title-show");
                vlc=new LibVLC(this,opts);
            }
            Slot slot=new Slot(new MediaPlayer(vlc));created=slot;players.add(slot);
            slot.player.attachViews(layout,null,false,false);
            slot.player.setEventListener(event->{
                int type=event.type;
                int outputs=type==MediaPlayer.Event.Vout?event.getVoutCount():0;
                ui.post(()->{
                    if(id!=videoGeneration||slot.closed)return;
                    if(type==MediaPlayer.Event.Vout&&outputs>0){
                        slot.output=true;
                        if("single".equals(screen)&&!slot.frames)label.setText("Waiting for video…");
                        else if(!"single".equals(screen)&&!slot.frames)label.setText("Waiting for video…");
                    }
                    if(audio&&(type==MediaPlayer.Event.Playing||type==MediaPlayer.Event.Vout)){
                        playback.postDelayed(()->{
                            if(id!=videoGeneration||slot.closed)return;
                            try{
                                int tracks=slot.player.getAudioTracksCount();
                                if(tracks>0){
                                    slot.player.setVolume(100);
                                    int current=slot.player.getAudioTrack();
                                    MediaPlayer.TrackDescription[] available=slot.player.getAudioTracks();
                                    if(current<0&&available!=null)for(MediaPlayer.TrackDescription track:available)if(track.id>=0){slot.player.setAudioTrack(track.id);break;}
                                    slot.audioReady=slot.player.getAudioTrack()>=0;
                                    if(slot.frames)label.setText(slot.audioReady?"Live · Audio on":"Live · Audio track unavailable");
                                }else if(slot.frames)label.setText("Live · No audio track reported by camera");
                            }catch(RuntimeException e){if(slot.frames)label.setText("Live · Audio status unavailable");}
                        },2500);
                    }
                    if(type==MediaPlayer.Event.EncounteredError||type==MediaPlayer.Event.EndReached)
                        reconnect(camera,hd,layout,label,attempt,audio,id,slot);
                });
            });
            Media media=new Media(vlc,Uri.parse(stream.address));slot.media=media;
            {
                media.setHWDecoderEnabled(attempt<2,false);
                if(single||"grid".equals(screen))media.addOption(":network-caching="+(attempt==0?500:1000));
                media.addOption(":rtsp-tcp");media.addOption(":rtsp-user="+stream.username);
                media.addOption(":rtsp-pwd="+stream.password);
                if(!audio)media.addOption(":no-audio");
                else media.addOption(":audio");
                slot.player.setMedia(media);
            }
            slot.player.setVolume(audio?100:0);
            slot.player.play();
            if("single".equals(screen)){
                final long began=SystemClock.uptimeMillis();
                playback.postDelayed(new Runnable(){
                    long previous=-1;
                    long lastFrame=began;
                    @Override public void run(){
                        if(id!=videoGeneration||slot.closed)return;
                        long displayed=displayedPictures(slot);
                        long now=SystemClock.uptimeMillis();
                        if(displayed>0&&displayed!=previous){
                            lastFrame=now;
                            if(!slot.frames){slot.frames=true;liveConnected(camera,hd,attempt,true);}
                            label.setText("Live"+(audio?(slot.audioReady?" · Audio on":" · Audio requested"):" · Muted"));
                        }
                        previous=displayed;
                        if(displayed<0&&slot.output){
                            // Some LibVLC builds do not expose media statistics.
                            // Do not assume frames are displayed; retain manual quality recovery.
                            label.setText("Video connected"+(slot.audioReady?" · Audio on":""));
                            liveConnected(camera,hd,attempt,false);return;
                        }
                        if(now-lastFrame>(slot.frames?12000:attempt==0?7000:12000)){
                            reconnect(camera,hd,layout,label,attempt,audio,id,slot);return;
                        }
                        playback.postDelayed(this,slot.frames?2000:250);
                    }
                },250);
            }else playback.postDelayed(new Runnable(){
                long previous=-1,lastFrame=SystemClock.uptimeMillis();
                public void run(){
                    if(id!=videoGeneration||slot.closed)return;
                    long count=displayedPictures(slot),now=SystemClock.uptimeMillis();
                    if(count>0&&count!=previous){
                        lastFrame=now;label.setVisibility(View.GONE);
                        if(!slot.frames){slot.frames=true;reportGridTiming(camera,"First frame observed · "+(SystemClock.elapsedRealtime()-attemptStarted)+" ms · Dashboard total "+(SystemClock.elapsedRealtime()-gridOpenedAt)+" ms · Attempt "+(attempt+1));}
                    }
                    previous=count;
                    if(count<0&&slot.output){
                        label.setVisibility(View.GONE);reportGridTiming(camera,"Video output ready (frame statistics unavailable) · "+(SystemClock.elapsedRealtime()-attemptStarted)+" ms");return;
                    }
                    if(now-lastFrame>(slot.frames?15000L:attempt==0?8000L:12000L)){reconnect(camera,hd,layout,label,attempt,audio,id,slot);return;}
                    playback.postDelayed(this,slot.frames?2000L:500L);
                }
            },500L);
        }catch(Exception|LinkageError e){
            if(created!=null){created.close();players.remove(created);}
            reconnect(camera,hd,layout,label,attempt,audio,id,null);
        }
    }
    private long displayedPictures(Slot slot){
        try{
            Object stats=slot.media.getClass().getMethod("getStats").invoke(slot.media);
            if(stats==null)return 0;
            return ((Number)stats.getClass().getField("displayedPictures").get(stats)).longValue();
        }catch(Exception|LinkageError e){return -1;}
    }
    private void releaseAll(){
        videoGeneration++;playback.removeCallbacksAndMessages(null);ui.removeCallbacks(hideControls);
        clipRequest++;thumbnailGeneration++;activeThumbnailRows.clear();liveEpoch++;
        cancelShiftSeek();shiftLoading=null;dvrEnabled=false;followDvrLive=false;dvrFailure="";dvrBufferingSince=0;shiftReplay=false;shiftUnavailable=false;shiftStartQueued=false;liveTimingReported=false;pendingShiftBehind=-1;
        if(shiftView!=null)shiftView.setPlayer(null);shiftView=null;
        if(shiftPlayer!=null){try{shiftPlayer.release();}catch(RuntimeException ignored){}shiftPlayer=null;}
        if(timeShift!=null){timeShift.close();timeShift=null;}
        liveVideoFrame=null;shiftControls=null;shiftTimeline=null;shiftStatus=null;shiftStartLabel=null;shiftEndLabel=null;eventTimeline=null;shiftPause=null;shiftLive=null;dvrButton=null;
        if(streamPlayer!=null){try{streamPlayer.release();}catch(RuntimeException ignored){}streamPlayer=null;}
        recordedEventMode=false;
        if(recordedVideo!=null){try{recordedVideo.stopPlayback();}catch(RuntimeException ignored){}recordedVideo=null;}
        recordedPlayer=null;
        if(privateEventClip!=null){privateEventClip.delete();privateEventClip=null;}
        qualityButton=null;singleCanvas=null;singleBar=null;singleHeading=null;activeCamera=null;activeAudio=false;controlsHidden=false;tileButtons.clear();
        for(Slot s:players)s.close();players.clear();
        if(vlc!=null){try{vlc.release();}catch(RuntimeException ignored){}vlc=null;}
    }
    private void toggle(String title,String key,boolean def,Runnable changed){
        Switch s=new Switch(this);s.setText(title);s.setTextSize(16);s.setTextColor(WHITE);
        s.setPadding(dp(10),dp(4),dp(10),dp(4));s.setBackground(focusBackground());
        s.setChecked(alerts.get(key,def));s.setFocusable(true);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,dp(46));p.topMargin=dp(6);root.addView(s,p);
        s.setOnCheckedChangeListener((v,on)->{alerts.put(key,on);if(changed!=null)changed.run();});
    }
    private void showSettings(){
        if(notificationOnly){finish();return;}
        if(settingsUntil<=SystemClock.elapsedRealtime()){verifySettings();return;}
        if(!unlocked("settings","Settings","Manage your cameras, privacy and notifications",false))return;
        ui.removeCallbacks(settingsExpiry);ui.postDelayed(settingsExpiry,Math.max(1,settingsUntil-SystemClock.elapsedRealtime()));
        LinearLayout shell=new LinearLayout(this);shell.setOrientation(LinearLayout.HORIZONTAL);root.addView(shell,new LinearLayout.LayoutParams(-1,0,1));
        LinearLayout nav=new LinearLayout(this);nav.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams np=new LinearLayout.LayoutParams(dp(180),-1);np.rightMargin=dp(12);shell.addView(nav,np);
        ScrollView scroll=new ScrollView(this);scroll.setFillViewport(true);shell.addView(scroll,new LinearLayout.LayoutParams(0,-1,1));
        LinearLayout content=new LinearLayout(this);content.setOrientation(LinearLayout.VERTICAL);content.setPadding(dp(12),dp(5),dp(12),dp(8));content.setBackground(glass());scroll.addView(content);
        Button chosen=null;
        for(String category:new String[]{"Cameras","Playback","Security","Notifications","Local detection","Popups","Diagnostics","Account"}){
            Button b=makeButton((settingsCategory.equals(category)?"●  ":"")+category,()->{settingsCategory=category;showSettings();});
            b.setGravity(Gravity.CENTER_VERTICAL|Gravity.START);LinearLayout.LayoutParams bp=new LinearLayout.LayoutParams(-1,dp(37));bp.bottomMargin=dp(3);nav.addView(b,bp);
            if(settingsCategory.equals(category))chosen=b;
        }
        Button done=makeButton("‹ Cameras",this::showGrid);nav.addView(done,new LinearLayout.LayoutParams(-1,dp(37)));
        root=content;section(settingsCategory);
        switch(settingsCategory){
            case "Cameras":
                button("Refresh cameras ("+allCameras.size()+" found)",this::refreshCameras);
                button("Organize cameras / layout",this::showManage);
                toggle("Activity event thumbnails","activityThumbnails",true,null);
                root.addView(text("Single-camera quality choices are remembered. SD is the default.",14,MUTED));
                break;
            case "Playback":
                section("Live viewing");
                toggleSecurity("Keep screen awake on live cameras","keepAwake",true);
                toggleSecurity("Float controls over video","floatingControls",false);
                toggle("Low-memory mode (single camera dashboard)","lowMemory",false,()->{gridPage=0;});
                root.addView(text("Float controls places controls over the video instead of below it.",14,MUTED));
                section("Local DVR");
                button("Rewind retention: "+bufferMinutes()+" minutes",this::chooseBufferDuration);
                root.addView(text("Enable DVR from a camera page. Buffered live viewing is muted and delayed. Local footage clears when leaving the camera.",13,MUTED));
                break;
            case "Security":
                String mode=pinMode();
                String summary="strict".equals(mode)?"Ask for PIN every time":"convenience".equals(mode)?"No PIN for live cameras":"Remember my PIN for "+pinDurationLabel();
                root.addView(text(summary,17,ACCENT));
                button("When should we ask for your PIN?",this::chooseMode);
                if("balanced".equals(mode))button("Remember my PIN for: "+pinDurationLabel(),this::chooseDuration);
                root.addView(text("Your PIN is still needed for protected settings. Lock now makes the app ask again immediately.",14,MUTED));
                toggleSecurity("View camera alerts without entering PIN","notification",true);
                toggleSecurity("Ask for PIN after TV wakes up","sleep",false);
                toggle("Ask for PIN after 5 minutes of inactivity","idleLock",false,this::resetIdle);
                button("Change security PIN",this::showChangePin);
                button("Lock now",()->lock("Camera access locked."));
                break;
            case "Notifications":
                section("General");
                toggle("Camera notifications","enabled",false,()->{
                    if(alerts.enabled()){
                        if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
                            beginPermissionTrip();requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},100);
                        }
                        AlertService.start(this);
                    }else AlertService.stop(this);
                });
                toggle("Do not disturb","dnd",false,null);
                toggle("Instant alerts when available","realtime",false,null);
                root.addView(text("Receives camera updates as they happen. Regular event checks continue if instant updates are unavailable.",13,MUTED));
                toggle("Play notification sound","chime",false,null);
                section("Which events to show");
                button("Alert preset: "+alerts.profile(),()->chooseAlertText("Alert preset","profile",new String[]{"Casual","Balanced","Security"}));
                button("Choose cameras",this::chooseAlertCameras);
                toggle("Doorbell rings","doorbell",true,null);
                toggle("People detected","person",alerts.get("motion",false),null);
                toggle("People lingering","linger",true,null);
                toggle("Other motion","motion",false,null);
                section("When to notify");
                toggle("Home / Armed Stay","stay",true,null);
                toggle("Away / Armed Away","away",true,null);
                toggle("Disarmed","disarmed",false,null);
                section("Quiet hours");
                Switch quiet=new Switch(this);quiet.setText("Schedule quiet hours");quiet.setTextSize(16);quiet.setTextColor(WHITE);quiet.setPadding(dp(10),dp(4),dp(10),dp(4));quiet.setBackground(focusBackground());quiet.setChecked(alerts.get("quietEnabled",false));quiet.setFocusable(true);
                LinearLayout.LayoutParams quietParams=new LinearLayout.LayoutParams(-1,dp(46));quietParams.topMargin=dp(6);root.addView(quiet,quietParams);
                LinearLayout schedule=new LinearLayout(this);schedule.setOrientation(LinearLayout.VERTICAL);root.addView(schedule,new LinearLayout.LayoutParams(-1,-2));
                LinearLayout notificationContent=root;root=schedule;
                button("Starts at "+minuteLabel(alerts.quietStart()),()->chooseQuietTime(true));
                button("Ends at "+minuteLabel(alerts.quietEnd()),()->chooseQuietTime(false));
                toggle("Allow highest-priority alerts","quietOverride",false,null);
                root=notificationContent;schedule.setVisibility(quiet.isChecked()?View.VISIBLE:View.GONE);
                quiet.setOnCheckedChangeListener((v,on)->{alerts.put("quietEnabled",on);schedule.setVisibility(on?View.VISIBLE:View.GONE);});
                section("Manage alerts");
                button("Notification history",this::showAlertHistory);
                button("Popup appearance & tests",()->{settingsCategory="Popups";showSettings();});
                break;
            case "Local detection":
                section("Monitoring");
                toggle("Enable local detection","localDetectionEnabled51",true,this::showSettings);
                button("Camera: "+localMotionLabel(),this::chooseLocalMotionCamera);
                if(alerts.localDetectionEnabled()){
                    button("Detection engine: "+(alerts.liveDetectionEngine()?"Live":"Buffered"),()->chooseAlertText("Detection engine","detectionEngine54",new String[]{"Live","Buffered"}));
                    root.addView(text("Live (experimental) analyzes fresh frames without waiting for recording. Buffered is the compatibility engine. Live falls back if the video path fails and pauses when Android reports low memory.",13,MUTED));
                    button("Detection mode: "+alerts.localDetectionMode(),()->chooseAlertText("Detection mode","localDetectionMode50",new String[]{"Basic motion","AI person"}));
                    button("Sensitivity: "+alerts.prefs.getString("localMotionSensitivity","Normal"),()->chooseAlertText("Sensitivity","localMotionSensitivity",new String[]{"Low","Normal","High","Very high"}));
                    if("AI person".equals(alerts.localDetectionMode())){
                        button("AI camera quality: "+alerts.prefs.getString("aiQuality52","SD"),()->chooseAlertText("AI camera quality","aiQuality52",new String[]{"SD","HD"}));
                        toggle("Automatic night vision enhancement","aiNight53",false,null);
                        button("AI confirmation: "+alerts.prefs.getString("aiConfirmMode53","Balanced"),()->chooseAlertText("AI confirmation","aiConfirmMode53",new String[]{"Responsive","Balanced","Strict"}));
                        button("AI framing: "+alerts.prefs.getString("aiFraming53","Full view"),()->chooseAlertText("AI framing","aiFraming53",new String[]{"Full view","Center zoom"}));
                        button("Detection area: "+alerts.prefs.getString("aiZone52","Full frame"),()->chooseAlertText("Detection area","aiZone52",new String[]{"Full frame","Ignore top 20%","Ignore top 35%"}));
                        root.addView(text("Balanced needs two matching detections within five analyzed frames. Responsive needs one valid detection; Strict needs three consecutive matches. Center zoom analyzes the center only, not the edges. SD is recommended for older TVs.",13,MUTED));
                    }
                    button("Live detection test",this::showLocalMotionTest);
                    button("Detection engine diagnostics",this::showLiveEngineDiagnostics);
                    section("Local event preview");
                    button("Preview: "+alerts.localPreviewMode(),()->chooseAlertText("Local alert preview","localPreview51",new String[]{"Snapshot","Recorded video","Text only"}));
                    root.addView(text("Snapshot shows the detection frame immediately. With Live, Recorded video prepares recent footage after the alert, then offers replay if available. With Buffered, it uses completed footage. No additional monitoring camera connection.",13,MUTED));
                }
                section("Pause schedule");
                toggle("Pause local detection during scheduled hours","localQuiet51",false,this::showSettings);
                if(alerts.get("localQuiet51",false)){
                    button("Pause at "+minuteLabel(alerts.localQuietStart()),()->chooseLocalQuietTime(true));
                    button("Resume at "+minuteLabel(alerts.localQuietEnd()),()->chooseLocalQuietTime(false));
                }
                root.addView(text("Turning detection off or scheduling a pause stops local camera analysis without changing Vivint alerts. Your camera selection is saved. Normal alerts still follow notification and PIN settings.",13,MUTED));
                break;
            case "Popups":
                section("Appearance & controls");
                toggle("Show popup over other apps","overlay",false,()->{if(alerts.get("overlay",false)&&!Settings.canDrawOverlays(this))openOverlaySettings();});
                button("Vivint event preview: "+previewLabel(alerts.previewMode()),this::choosePreviewMode);
                root.addView(text("Recorded video shows what happened; live video shows what is happening now. If a recording is unavailable, a snapshot or live video may be shown. A valid remembered PIN is required for camera imagery.",13,MUTED));
                toggle("Hands-free popup","passivePopup",false,null);
                root.addView(text("Off: Dismiss and View live buttons. On: closes automatically without taking remote focus.",13,MUTED));
                button("Position: "+alerts.position(),()->chooseAlertText("Popup position","popupPosition",new String[]{"Top right","Top left","Bottom right","Bottom left"}));
                button("Size: "+alerts.size(),()->chooseAlertText("Popup size","popupSize",new String[]{"Small","Medium","Large"}));
                button("Display for: "+durationLabel(alerts.durationSeconds()),this::choosePopupDuration);
                section("Test & permissions");
                button("Test notification",this::testNotification);
                if(alerts.get("overlay",false)&&!Settings.canDrawOverlays(this))button("Allow popups over other apps",this::openOverlaySettings);
                break;
            case "Diagnostics":
                section("Notifications & playback");
                button("Notification diagnostics",this::showNotificationDiagnostics);
                button("Detection engine diagnostics",this::showLiveEngineDiagnostics);
                button("Recording request diagnostics",this::showClipDiagnostics);
                section("Notification troubleshooting");
                toggle("Use software decoder for live previews","softwarePreview",false,null);
                toggle("Reduce live preview buffering","fastPreviewBuffer",false,null);
                button("Backup event check interval: "+alerts.pollSeconds()+" seconds",()->chooseAlertText("Backup event check interval","pollSeconds",new String[]{"15","30","60"}));
                root.addView(text("These advanced options can affect compatibility, speed and network use. Normally leave them unchanged.",13,MUTED));
                button("Test popup duration: "+durationLabel(alerts.testDurationSeconds()),()->chooseAlertText("Test duration (seconds)","testDuration",new String[]{"15","30","60","120","180","300"}));
                button("Test popup in 15 seconds",()->{
                    if(allCameras.isEmpty()){status.setText("No available cameras.");return;}
                    status.setText(AlertService.test(this,allCameras.get(0).name,true)?"Test in 15 seconds. Open another app now.":"Could not start notification service.");
                });
                button("Dismiss active popup",()->AlertService.dismiss(this));
                button("Popup permissions",this::openOverlaySettings);
                section("Storage & advanced reports");
                button("Camera recording & storage health",this::showRecordingDiagnostics);
                button("Smart Drive compatibility",this::showRecordingStatus);
                button("Event recording capability report",this::showEventRecordingReport);
                button("Recording retrieval investigation",this::showRecordingRetrievalReport);
                button("Imported recordings / local playback test",this::showImportedRecordings);
                toggle("History timestamps without timezone use TV local time","historyLocalTime",false,null);
                root.addView(text("Default UTC. Only change when timestamps differ from Vivint.",13,MUTED));break;
            case "Account":
                long days=Math.max(1,(sessionUntil-System.currentTimeMillis()+86399999L)/86400000L);
                root.addView(text("Full Vivint sign-in expires in "+days+" day(s).",16,ACCENT));
                button("Forget session / Sign out",this::confirmSignOut);
                section("About");renderAbout();break;
            default:renderAbout();

        }
        if(chosen!=null)chosen.requestFocus();
    }
    private void renderAbout(){
        root.addView(text("VintLens · Version 0.55",22,WHITE));
        section("Developer");
        root.addView(text("@1TickRob · Independent software developer\nA community project built for convenient viewing of authorized home cameras on Android TV.",15,MUTED));
        root.addView(text("X / Twitter: @1TickRob",14,ACCENT));
        section("Free & unofficial");
        root.addView(text("Provided free of charge. This independent project is not affiliated with, endorsed by, or supported by Vivint or its affiliates. Vivint and other third-party names belong to their respective owners. Use only accounts and cameras you are authorized to access, and follow applicable laws, privacy obligations and service terms.",14,MUTED));
        section("Safety & disclaimer");
        root.addView(text("Experimental software provided AS IS and AS AVAILABLE, without warranties, including fitness for a particular purpose, reliability, availability or noninfringement. To the extent permitted by law, the authors and contributors disclaim liability for losses arising from use or inability to use this software. Nothing excludes liability that cannot lawfully be excluded. Do not rely on this app for emergency response, alarm monitoring, or critical security decisions. Use the official Vivint app and monitoring service. Alerts, playback availability and compatibility are not guaranteed.",14,MUTED));
        section("Privacy");
        root.addView(text("Your account and compatible camera inventory are retrieved from Vivint. Account session tokens are stored locally using Android Keystore encryption. Your Vivint password is not persisted. Live video uses local network streams; this app has no developer-operated analytics or video upload service. Camera names and layout preferences remain on your device. Anyone with authorized TV access may view cameras according to your PIN settings. Sign out to remove the stored session.",14,MUTED));
        section("Open-source acknowledgments");
        root.addView(text("vivintpy (Nathan Spencer), MIT. LibVLC (VideoLAN and contributors), LGPL; individual modules may carry additional licenses. OkHttp (Square and contributors), Apache 2.0. All third-party license rights remain intact.",14,MUTED));
        button("License notices",this::showLicenses);
    }
    private void showLicenses(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        StringBuilder notice=new StringBuilder();
        for(String name:new String[]{"VIVINTPY-MIT.txt","LIBVLC-LGPL.txt","OKHTTP-APACHE.txt","THIRD-PARTY.txt"}){
            try(java.io.InputStream input=getAssets().open("licenses/"+name)){
                java.io.ByteArrayOutputStream output=new java.io.ByteArrayOutputStream();byte[] buf=new byte[4096];int n;
                while((n=input.read(buf))!=-1)output.write(buf,0,n);
                notice.append(name).append("\n").append(output.toString("UTF-8")).append("\n\n");
            }catch(Exception e){notice.append(name).append(": See source repository.\n");}
        }
        TextView detail=text(notice.toString(),12,WHITE);detail.setTextIsSelectable(false);detail.setPadding(dp(12),dp(8),dp(12),dp(8));
        ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(detail);
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("License notices").setView(scroll).setPositiveButton("Close",null).show();
    }
    private void verifySettings(){
        if(sessionUntil<=System.currentTimeMillis()||viewUntil<=System.currentTimeMillis()){expireView();return;}
        releaseAll();screen="settingsPin";busy=false;
        authPage("Protected settings","Enter your PIN to change security, account or camera preferences.","Settings access");
        EditText pin=field("Security PIN",InputType.TYPE_CLASS_NUMBER|InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        button("Continue",()->{
            if(busy)return;String value=pin.getText().toString();
            if(!value.matches("[0-9]{6}")){status.setText("Enter your six-digit PIN.");return;}
            pin.setText("");busy=true;authFeedback("Checking PIN…",true);int gen=generation;
            worker.execute(()->{
                try{long until=vault.checkPin(value);ui.post(()->{
                    if(!current(gen)||!"settingsPin".equals(screen))return;
                    grantAfterPin(until);settingsUntil=SystemClock.elapsedRealtime()+300000L;busy=false;showSettings();
                });}catch(Exception e){ui.post(()->{if(current(gen)&&"settingsPin".equals(screen)){busy=false;authFeedback(safe(e),false);if(!vault.exists()||safe(e).contains("Locked")||safe(e).contains("PIN locked"))lock(safe(e));}});}
            });
        });
        button("Cancel",this::showGrid);pin.setFocusable(false);pin.setCursorVisible(false);if(!numericKeys.isEmpty())numericKeys.get(0).requestFocus();resetIdle();
    }
    private void toggleSecurity(String title,String key,boolean def){
        Switch s=new Switch(this);s.setText(title);s.setTextColor(WHITE);s.setTextSize(15);s.setPadding(dp(10),dp(3),dp(4),dp(3));s.setBackground(focusBackground());
        s.setChecked(securityPrefs().getBoolean(key,def));s.setFocusable(true);s.setEnabled(!"strict".equals(pinMode())||"keepAwake".equals(key)||"floatingControls".equals(key));
        root.addView(s,new LinearLayout.LayoutParams(-1,dp(46)));
        s.setOnCheckedChangeListener((view,on)->securityPrefs().edit().putBoolean(key,on).apply());
    }
    private String pinDurationLabel(){
        int hours=pinHours();return hours>=24&&hours%24==0?(hours/24)+" "+(hours==24?"day":"days"):hours+" "+(hours==1?"hour":"hours");
    }
    private void chooseMode(){
        String[] labels={"Never for live cameras (Convenience)","Remember my PIN (Balanced)","Every time I open the app (Strict)"};
        String[] modes={"convenience","balanced","strict"};int selected=Arrays.asList(modes).indexOf(pinMode());
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("When should we ask for your PIN?").setSingleChoiceItems(labels,selected,(dialog,index)->{
            if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime()){dialog.dismiss();return;}
            securityPrefs().edit().putString("mode",modes[index]).apply();dialog.dismiss();grantAfterPin(sessionUntil);showSettings();
        }).setNegativeButton("Cancel",null).show();
    }
    private void chooseDuration(){
        int[] hours={1,12,24,168,720};String[] labels={"1 hour","12 hours","24 hours","7 days","30 days"};
        int selected=-1;for(int i=0;i<hours.length;i++)if(hours[i]==pinHours())selected=i;
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("How long should we remember your PIN?").setSingleChoiceItems(labels,selected,(dialog,index)->{
            if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime()){dialog.dismiss();return;}
            securityPrefs().edit().putInt("hours",hours[index]).apply();dialog.dismiss();grantAfterPin(sessionUntil);showSettings();
        }).setNegativeButton("Cancel",null).show();
    }
    private String previewLabel(String value){
        if(AlertTiming.RECORDING.equals(value))return "Recorded video (preferred)";
        if(AlertTiming.SNAPSHOT.equals(value))return "Event photo";
        if(AlertTiming.LIVE.equals(value))return "Live video";
        return "Text only";
    }
    private void choosePreviewMode(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        String[] modes={AlertTiming.RECORDING,AlertTiming.LIVE,AlertTiming.SNAPSHOT,AlertTiming.TEXT};
        String[] labels=new String[modes.length];for(int i=0;i<modes.length;i++)labels[i]=previewLabel(modes[i]);
        int selected=Arrays.asList(modes).indexOf(alerts.previewMode());
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Notification preview").setSingleChoiceItems(labels,selected,(d,i)->{
            if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){alerts.previewMode(modes[i]);d.dismiss();showSettings();}else d.dismiss();
        }).setNegativeButton("Cancel",null).show();
    }
    private void chooseAlertText(String title,String key,String[] values){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        String current="profile".equals(key)?alerts.profile():"popupPosition".equals(key)?alerts.position():"autoViewDelay".equals(key)?String.valueOf(alerts.autoViewDelaySeconds()):"testDuration".equals(key)?String.valueOf(alerts.testDurationSeconds()):"previewMode".equals(key)?alerts.previewMode():"pollSeconds".equals(key)?String.valueOf(alerts.pollSeconds()):"localMotionSensitivity".equals(key)?alerts.prefs.getString(key,"Normal"):"localDetectionMode50".equals(key)?alerts.localDetectionMode():"localPreview51".equals(key)?alerts.localPreviewMode():"aiQuality52".equals(key)?alerts.prefs.getString(key,"SD"):"aiZone52".equals(key)?alerts.prefs.getString(key,"Full frame"):"aiConfirmMode53".equals(key)?alerts.prefs.getString(key,"Balanced"):"aiFraming53".equals(key)?alerts.prefs.getString(key,"Full view"):"detectionEngine54".equals(key)?(alerts.liveDetectionEngine()?"Live":"Buffered"):alerts.size();
        int selected=java.util.Arrays.asList(values).indexOf(current);
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle(title).setSingleChoiceItems(values,selected,(d,i)->{
            if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){
                if("profile".equals(key))alerts.applyProfile(values[i]);else if("previewMode".equals(key))alerts.previewMode(values[i]);else alerts.setText(key,values[i]);
                d.dismiss();showSettings();
            }else d.dismiss();
        }).setNegativeButton("Cancel",null).show();
    }
    private String liveEngineReport(SharedPreferences d){
        long last=d.getLong("liveLastReceive54",0);
        return "Selected: "+(alerts.liveDetectionEngine()?"Live":"Buffered")+" · Last active: "+d.getString("liveEngine54","Not started")
            +"\nLive recovery: "+d.getString("liveFallback54","None")
            +"\nLast decoder frame: "+(last==0?"None":EventTimestamp.display(last))
            +"\nDecoder frames/s: "+String.format(Locale.US,"%.1f",d.getInt("liveFps54",0)/10f)+" · Sample interval: "+d.getInt("liveInterval54",0)+" ms"
            +"\nReceived: "+d.getLong("liveReceived54",0)+" · Sampled: "+d.getLong("liveSampled54",0)
            +"\nSuperseded: "+d.getLong("liveReplaced54",0)+" · Throttled: "+d.getLong("liveThrottled54",0)+" · Stale: "+d.getLong("liveStale54",0)
            +"\nLast sample age at analysis: "+d.getLong("liveFrameAge54",0)+" ms"
            +"\nLast sample to confirmation: "+d.getLong("liveSampleToConfirm54",0)+" ms"
            +"\nLast sample to notification: "+d.getLong("liveSampleToPopup54",0)+" ms"
            +"\nAvailable RAM: "+d.getLong("liveRam54",0)+" MiB · Main process CPU: "+d.getInt("liveCpu54",0)+"% of one core (AI process excluded)"
            +"\nRolling recording: "+(d.getBoolean("liveRecording54",false)?"On":"Off")
            +"\nLast buffer check: "+d.getString("liveBufferStatus55","Not checked")
            +"\nCompleted buffer: "+String.format(Locale.US,"%.1f",d.getLong("liveBufferDuration55",0)/1000d)+"s · "+d.getInt("liveBufferSegments55",0)+" segments · "+d.getInt("liveBufferFiles55",0)+" files · "+String.format(Locale.US,"%.2f",d.getLong("liveBufferBytes55",0)/1048576d)+" MiB"
            +"\nLast completed file: "+(d.getLong("liveBufferLatest55",0)==0?"None":EventTimestamp.display(d.getLong("liveBufferLatest55",0)))
            +"\nLast clip preparation: "+d.getString("liveClipStage55","None")+" · Wait "+d.getLong("liveClipWait55",0)+" ms · Copy "+d.getLong("liveClipPrepare55",0)+" ms"
            +"\nPrepared clip: "+String.format(Locale.US,"%.1f",d.getLong("liveClipDuration55",0)/1000d)+"s · "+d.getInt("liveClipSegments55",0)+" segments · "+String.format(Locale.US,"%.2f",d.getLong("liveClipBytes55",0)/1048576d)+" MiB"
            +"\nPlayback: "+d.getString("livePlaybackStage55","Not attempted")+" · First frame "+d.getLong("liveClipFirstFrame55",0)+" ms"
            +"\nMonitoring: "+d.getString("localMotion","Not started")
            +"\nBackground: "+d.getString("motionBackground53","None")
            +"\nPreview: "+d.getString("localPreview53Status","None")
            +"\nTiming starts when a decoded frame is received locally; camera/network delay is not measured. Values show the most recent live session.";
    }
    private void showLiveEngineDiagnostics(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        TextView details=text("",14,WHITE);details.setPadding(dp(15),dp(10),dp(15),dp(10));
        ScrollView scroll=new ScrollView(this);scroll.addView(details);
        android.app.AlertDialog dialog=new android.app.AlertDialog.Builder(this).setTitle("Detection engine diagnostics").setView(scroll).setPositiveButton("Close",null).create();
        closeProtectedDialog();protectedDialog=dialog;
        final Runnable[] ticker=new Runnable[1];
        ticker[0]=()->{if(!dialog.isShowing()||!motionSettingsAllowed())return;details.setText(liveEngineReport(getSharedPreferences("alert_diagnostics",MODE_PRIVATE)));ui.postDelayed(ticker[0],1000L);};
        dialog.setOnDismissListener(v->{ui.removeCallbacks(ticker[0]);if(protectedDialog==dialog)protectedDialog=null;});
        dialog.show();ui.post(ticker[0]);
    }
    private void showLocalMotionTest(){
        if(!motionSettingsAllowed())return;
        if(!alerts.enabled()||alerts.localMotionCamera(vault.sessionMarker()).isEmpty()){
            status.setText("Enable camera notifications and select a local motion camera first.");return;
        }
        closeProtectedDialog();motionTestOpen=true;AlertService.start(this);
        LinearLayout panel=new LinearLayout(this);panel.setOrientation(LinearLayout.VERTICAL);panel.setPadding(dp(20),dp(12),dp(20),dp(12));
        ImageView sample=new ImageView(this);sample.setScaleType(ImageView.ScaleType.FIT_CENTER);sample.setContentDescription("Latest locally analyzed camera sample with detection boxes");panel.addView(sample,new LinearLayout.LayoutParams(-1,dp(150)));
        TextView details=text("Starting frame analysis…",15,WHITE);panel.addView(details,new LinearLayout.LayoutParams(-1,-2));
        ProgressBar meter=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);meter.setMax(100);meter.setProgressTintList(android.content.res.ColorStateList.valueOf(ACCENT));panel.addView(meter,new LinearLayout.LayoutParams(-1,dp(12)));
        ScrollView scroll=new ScrollView(this);scroll.addView(panel);
        android.app.AlertDialog dialog=new android.app.AlertDialog.Builder(this).setTitle("Local detection test · "+localMotionLabel()).setView(scroll).setPositiveButton("Close",null).create();
        protectedDialog=dialog;
        final Runnable[] ticker=new Runnable[1];
        ticker[0]=()->{
            if(!dialog.isShowing()||!motionTestActive()){if(dialog.isShowing())dialog.dismiss();return;}
            SharedPreferences d=getSharedPreferences("alert_diagnostics",MODE_PRIVATE);
            String state=d.getString("localMotion","Starting");
            long frames=d.getLong("motionFrames",0),last=d.getLong("motionLastFrame",0),movement=d.getLong("motionLastMovement",0);
            boolean ai="AI person".equals(alerts.localDetectionMode());
            String prefix=ai?"ai51":"basic51";
            int score=d.getInt(prefix+"Score",0),threshold=d.getInt(prefix+"Threshold",0);
            movement=d.getLong(prefix+"Last",0);
            meter.setProgress(score);
            details.setText(state+"\nEngine: "+d.getString("liveEngine54","Not started")+(alerts.liveDetectionEngine()?" · Last frame age: "+d.getLong("liveFrameAge54",0)+" ms":"")+"\nMode: "+alerts.localDetectionMode()+" · "+(ai?"Person confidence":"Movement")+": "+score+"% / "+threshold+"%\nFrames: "+frames+" · Unique: "+d.getLong("motionUniqueFrames",0)+" · Repeated: "+d.getLong("motionDuplicateFrames",0)+"\nDecode failures: "+d.getLong("motionDecodeFailures",0)+" · AI inference: "+d.getLong("personInferenceMs",0)+" ms\n"+(ai?"Valid AI candidates: ":"People: ")+d.getInt("personCount",0)+" · Last frame: "+(last==0?"None":EventTimestamp.display(last))+"\nLast detection: "+(movement==0?"None":EventTimestamp.display(movement))+"\n"+(ai?"Highest person confidence: ":"Highest movement: ")+d.getInt(prefix+"Peak",0)+"%\n"+(ai?"AI":"Basic")+" detections: "+d.getLong(prefix+"Detections",0)+" · Notifications: "+d.getLong(prefix+"Delivered",0)+"\nLast result: "+d.getString(prefix+"Decision","No detection in this mode")+"\nCurrent error: "+d.getString("motionActiveError53","None")+"\nPrevious error: "+d.getString("motionLastError","None")+"\nAI status: "+d.getString("personRuntimeStatus","Not started")+(ai?"\nAI validation: "+d.getString("aiValidation52","Waiting for frame")+"\nConfirmation: "+d.getInt("aiConfirm52",0)+"/"+d.getInt("aiRequired53",2)+" · Confirmed present: "+(d.getBoolean("aiPresent53",false)?"Yes":"No")+" · Rejected: "+d.getLong("aiRejected52",0)+"\nSource: "+d.getString("aiSource52","Waiting")+" · "+d.getString("aiNightState52","Night enhancement pending"):""));
            int[] frame=LocalMotionMonitor.testSample(vault.sessionMarker());
            if(frame!=null){
                android.graphics.Bitmap bitmap=android.graphics.Bitmap.createBitmap(frame,LocalMotionMonitor.WIDTH,LocalMotionMonitor.HEIGHT,android.graphics.Bitmap.Config.ARGB_8888);sample.setImageBitmap(bitmap);
            }else sample.setImageDrawable(null);
            ui.postDelayed(ticker[0],1000L);
        };
        dialog.setOnDismissListener(d->{motionTestOpen=false;LocalMotionMonitor.clearTestSample();ui.removeCallbacks(ticker[0]);sample.setImageDrawable(null);if(protectedDialog==dialog)protectedDialog=null;});
        dialog.show();ui.post(ticker[0]);
    }
    private String localMotionLabel(){
        String selected=alerts.localMotionCamera(vault.sessionMarker());
        for(VivintClient.Camera camera:allCameras)if(camera.key.equals(selected))return camera.name;
        return "Off";
    }
    private void chooseLocalMotionCamera(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        final ArrayList<VivintClient.Camera> list=new ArrayList<>(allCameras);
        String[] names=new String[list.size()+1];names[0]="Off";int selected=0;
        String key=alerts.localMotionCamera(vault.sessionMarker());
        for(int i=0;i<list.size();i++){names[i+1]=list.get(i).name;if(list.get(i).key.equals(key))selected=i+1;}
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Local motion detection · Select an indoor camera")
            .setSingleChoiceItems(names,selected,(d,i)->{
                if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){
                    alerts.setLocalMotionCamera(i==0?"":list.get(i-1).key,vault.sessionMarker());
                    d.dismiss();showSettings();
                }else d.dismiss();
            }).setNegativeButton("Cancel",null).show();
    }
    private void chooseAlertCameras(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        final ArrayList<VivintClient.Camera> list=new ArrayList<>(allCameras);
        String[] names=new String[list.size()];boolean[] checked=new boolean[list.size()];
        for(int i=0;i<list.size();i++){VivintClient.Camera c=list.get(i);names[i]=c.name;checked[i]=alerts.cameraEnabled(AlertExtras.panel(c.key),c.name);}
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Camera notifications")
            .setMultiChoiceItems(names,checked,(d,i,on)->checked[i]=on)
            .setPositiveButton("Save",(d,w)->{if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime())
                for(int i=0;i<list.size();i++){VivintClient.Camera c=list.get(i);alerts.put(AlertExtras.cameraKey(AlertExtras.panel(c.key),c.name),checked[i]);}})
            .setNegativeButton("Cancel",null).show();
    }
    private String minuteLabel(int minute){return String.format(java.util.Locale.US,"%02d:%02d",minute/60,minute%60);}
    private void chooseLocalQuietTime(boolean start){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        int value=start?alerts.localQuietStart():alerts.localQuietEnd();
        protectedDialog=new android.app.TimePickerDialog(this,(view,h,m)->{
            if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){alerts.setMinute(start?"localQuietStart51":"localQuietEnd51",h*60+m);showSettings();}
        },value/60,value%60,true);
        protectedDialog.show();
    }
    private void chooseQuietTime(boolean start){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        int value=start?alerts.quietStart():alerts.quietEnd();
        protectedDialog=new android.app.TimePickerDialog(this,(view,h,m)->{
            if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){alerts.setMinute(start?"quietStart":"quietEnd",h*60+m);showSettings();}
        },value/60,value%60,true);
        protectedDialog.show();
    }
    private void showAlertHistory(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        TextView details=text(new AlertExtras(this).report(),15,WHITE);
        details.setPadding(dp(12),dp(8),dp(12),dp(8));
        ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(details);
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Notification history (local)")
            .setView(scroll).setPositiveButton("Close",null).setNeutralButton("Refresh",(d,w)->showAlertHistory()).show();
    }
    private String durationLabel(int seconds){return seconds<60?seconds+" seconds":seconds==60?"1 minute":(seconds/60)+" minutes";}
    private void choosePopupDuration(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        int[] values={15,30,60,120,180,300};
        String[] labels=new String[values.length];
        int selected=0;
        for(int i=0;i<values.length;i++){labels[i]=durationLabel(values[i]);if(values[i]==alerts.durationSeconds())selected=i;}
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Popup duration")
            .setSingleChoiceItems(labels,selected,(dialog,index)->{
                if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime()){dialog.dismiss();return;}
                alerts.durationSeconds(values[index]);dialog.dismiss();showSettings();
            }).setNegativeButton("Cancel",null).show();
    }
    private void testNotification(){
        if(allCameras.isEmpty()){status.setText("No available cameras.");return;}
        final int request=++testRequest;
        final String camera=allCameras.get(0).name;
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("test","Starting test…").apply();
        if(!AlertService.test(this,camera)){status.setText("Could not start notification service.");return;}
        status.setText("Testing notification and overlay…");
        for(int i=1;i<=5;i++){
            ui.postDelayed(()->{
                if(request!=testRequest||!"settings".equals(screen)||!visible)return;
                String result=getSharedPreferences("alert_diagnostics",MODE_PRIVATE).getString("test","No result.");
                status.setText(result);
            },i*1000L);
        }
    }
    private void showClipDiagnostics(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        SharedPreferences d=getSharedPreferences("alert_diagnostics",MODE_PRIVATE);
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Recording request diagnostics").setMessage(d.getString("clipRequestState","No recording requested yet")+"\n\n"+d.getString("clipTiming","No timing yet")+"\n\nLocal rewind: "+d.getString("shiftTiming","Not tested")+"\nBuffer: "+d.getString("shiftBuffer","Not tested")+"\n\nLive camera: "+d.getString("liveTiming","Not tested")+"\n\nDashboard cameras:\n"+d.getString("gridTiming","Not tested")).setPositiveButton("Close",null).show();
    }
    private void showNotificationDiagnostics(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        SharedPreferences d=getSharedPreferences("alert_diagnostics",MODE_PRIVATE);
        long attempt=d.getLong("lastAttempt",0),success=d.getLong("lastSuccess",0);
        String report="CONNECTION & MONITORING\nMonitoring: "+(AlertService.monitoring()?"Running":"Not running")
            +"\nHistory status: "+d.getString("pollState","No polling result yet")
            +"\nLast poll: "+(attempt==0?"Never":android.text.format.DateFormat.format("MMM d h:mm:ss a",attempt))
            +"\nLast successful sync: "+(success==0?"Never":android.text.format.DateFormat.format("MMM d h:mm:ss a",success))
            +"\n"+d.getString("pollReport","No event counts yet")
            +"\nNew eligible alerts in last poll: "+d.getInt("eligible",0)
            +"\n"+d.getString("filterReport","No filter counts yet")
            +"\n\nLOCAL DETECTION (last background check)\n"+d.getString("motionBackground53","No background check yet")+"\nLast background frame: "+EventTimestamp.display(d.getLong("motionBackgroundFrame53",0))+"\nLast background decision: "+d.getString("motionBackgroundDecision53","None")+"\nLast local preview: "+d.getString("localPreview53Status","None")+"\nEngine: "+d.getString("liveEngine54","Not started")+"\nLive sample-to-popup: "+d.getLong("liveSampleToPopup54",0)+" ms\n\nPOPUP DELIVERY\nLast delivery: "+d.getString("delivery","None")
            +"\nPopup duration: "+durationLabel(alerts.durationSeconds())+" · one alert at a time"
            +"\nPriority decision: "+d.getString("priorityDecision","None")
            +"\nLast popup opened: "+d.getString("popupOpened","None")
            +"\nLast popup closed: "+d.getString("popupClosed","None")
            +"\nWindow visibility callback: "+d.getString("windowVisibility","None")
            +"\nPreview state: "+d.getString("previewState","None")
            +"\nPreview lookup: "+d.getString("previewLookup","None")
            +"\nPopup remote focus: "+d.getString("popupFocus","None")
            +"\nAuto-open state: "+d.getString("autoViewState","None")
            +"\n\nREAL-TIME EVENTS\nReal-time subscription: "+d.getString("realtimeState","Disabled")
            +"\nReal-time messages: "+d.getInt("realtimeMessages",0)+" · doorbell signals: "+d.getInt("realtimeDings",0)+" · visitor hints: "+d.getInt("realtimeVisitors",0)
            +"\nLast real-time signal: "+EventTimestamp.display(d.getLong("realtimeLast",0))
            +"\nReal-time decision: "+d.getString("realtimeDecision","None")
            +"\n\nTIMING\nLast delivered source: "+d.getString("eventSource","None")
            +"\nEvent-to-notification latency: "+d.getString("eventLatency","None")
            +"\n"+d.getString("eventTiming","No real event timing yet")
            +"\nLast history request duration: "+d.getLong("lastRequestMs",0)+" ms"
            +"\nRetry backoff: "+d.getString("retryDelay","None")
            +"\nLast real preview source: "+d.getString("previewSource","None")
            +"\nQuiet hours currently: "+(alerts.quietNow()?"Active":"Inactive")
            +"\nOverlay permission: "+(Settings.canDrawOverlays(this)?"Granted":"Not granted")
            +"\nTimezone-free timestamps: "+(alerts.get("historyLocalTime",false)?"TV local time":"UTC")+" (assumption; compare latest received time with Vivint)."
            +"\nNormal polling: "+alerts.pollSeconds()+" seconds after the previous check completes, while TV is awake. Failed requests back off."
            +"\nCounts are from the existing panel history endpoint, not all Vivint recordings. No raw event data or account details are stored.";
        TextView details=text(report,15,WHITE);details.setPadding(dp(12),dp(8),dp(12),dp(8));
        ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(details);
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Notification diagnostics")
            .setView(scroll).setPositiveButton("Close",null)
            .setNeutralButton("Refresh report",(dialog,which)->showNotificationDiagnostics()).show();
    }
    private final Runnable activityRefresh=new Runnable(){
        @Override public void run(){
            if(!visible||stopped||!"activity".equals(screen)||sessionUntil<=System.currentTimeMillis()||viewUntil<=System.currentTimeMillis())return;
            loadOverview(true);
            ui.postDelayed(this,60000L);
        }
    };
    private boolean overviewLoading=false;
    private void loadOverview(boolean force){
        if(overviewLoading||!unlockedScreen()||(!force&&overview!=null&&SystemClock.elapsedRealtime()-overviewAt<60000))return;
        overviewLoading=true;int g=generation;
        worker.execute(()->{
            try{
                VivintClient.Overview value=vault.use(client->client.overview(alerts.get("historyLocalTime",false)));
                ui.post(()->{
                    overviewLoading=false;if(!current(g))return;
                    boolean changed=overview==null||!sameHistory(overview,value);
                    overview=value;overviewAt=SystemClock.elapsedRealtime();
                    if("grid".equals(screen))status.setText(cameras.size()+" cameras  ·  "+value.arm+" (last checked)"+(pages()>1?"  ·  Page "+(gridPage+1)+" of "+pages():""));
                    if("activity".equals(screen)){if(changed)renderActivity();else{status.setText(activitySummary());refreshMissingThumbnails(value);}}
                });
            }catch(Exception e){ui.post(()->{overviewLoading=false;if(current(g)&&"activity".equals(screen))status.setText("Recent activity could not be loaded. Try refresh.");});}
        });
    }
    private void showActivity(){
        if(!unlocked("activity","Recent activity","Select a camera event to play its recording or view live.",true))return;
        renderActivity();loadOverview(true);
        ui.removeCallbacks(activityRefresh);ui.postDelayed(activityRefresh,60000L);
    }
    private boolean sameHistory(VivintClient.Overview a,VivintClient.Overview b){
        if(a.historyAvailable!=b.historyAvailable||a.events.size()!=b.events.size()||!a.stats.report().equals(b.stats.report()))return false;
        for(int i=0;i<a.events.size();i++){
            VivintClient.History x=a.events.get(i),y=b.events.get(i);
            if(x.time!=y.time||!x.kind.equals(y.kind)||!x.camera.equals(y.camera))return false;
        }
        return true;
    }
    private String activitySummary(){
        return overview==null?"Loading activity…":overview.arm+" · History as of "+android.text.format.DateFormat.format("h:mm a",System.currentTimeMillis()-(SystemClock.elapsedRealtime()-overviewAt))+" · Auto refresh: 60s";
    }
    private String activityType="All events",activityCamera="All cameras",activityDate="All recent";
    private void activityFilter(String title,String[] values,java.util.function.Consumer<String> setter){
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle(title).setItems(values,(d,i)->{if("activity".equals(screen)){setter.accept(values[i]);renderActivity();}}).setNegativeButton("Cancel",null).show();
    }
    private LinearLayout activityToolbar(){
        LinearLayout bar=new LinearLayout(this);bar.setOrientation(LinearLayout.HORIZONTAL);bar.setClipChildren(false);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,dp(42));p.topMargin=dp(5);p.bottomMargin=dp(7);root.addView(bar,p);return bar;
    }
    private void renderActivity(){
        if(!"activity".equals(screen))return;
        final int thumbGeneration=++thumbnailGeneration;
        activeThumbnailRows.clear();
        ArrayList<ThumbRow> thumbnailRows=activeThumbnailRows;
        page("Recent activity",activitySummary(),true);
        LinearLayout filters=activityToolbar();
        tool(filters,activityType,()->activityFilter("Event type",new String[]{"All events","Doorbell pressed","Person lingering","Person seen","Motion detected","System events"},v->activityType=v));
        tool(filters,activityCamera,()->{ArrayList<String> names=new ArrayList<>();names.add("All cameras");for(VivintClient.Camera c:allCameras)if(!names.contains(c.name))names.add(c.name);activityFilter("Camera",names.toArray(new String[0]),v->activityCamera=v);});
        tool(filters,activityDate,()->activityFilter("Date",new String[]{"All recent","Today","Last 24 hours"},v->activityDate=v));
        LinearLayout actions=activityToolbar();tool(actions,"Refresh",()->loadOverview(true));tool(actions,"Back to cameras",this::showGrid);
        if(overview!=null){
            root.addView(text("Select an event to play its recording",13,MUTED));
            long today=java.time.LocalDate.now().atStartOfDay(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli();
            int displayed=0;
            if(!overview.historyAvailable)root.addView(text("History unavailable for one or more panels. Refresh to try again.",15,MUTED));
            else if(overview.events.isEmpty())root.addView(text("No recent recognized camera or alarm events.",15,MUTED));
            for(VivintClient.History event:overview.events){
                if(!"All events".equals(activityType)&&!("System events".equals(activityType)?event.kind.startsWith("System "):activityType.equals(event.kind)))continue;
                if(!"All cameras".equals(activityCamera)&&!activityCamera.equalsIgnoreCase(event.camera))continue;
                if("Today".equals(activityDate)&&event.time<today)continue;
                if("Last 24 hours".equals(activityDate)&&System.currentTimeMillis()-event.time>86400000L)continue;
                displayed++;
                String time=android.text.format.DateFormat.format("MMM d  ·  h:mm a",event.time).toString();
                VivintClient.Camera match=null;
                for(VivintClient.Camera camera:allCameras)if(camera.key.equals(event.panel+":"+event.device)){match=camera;break;}
                final VivintClient.Camera target=match;
                final boolean systemEvent=event.kind.startsWith("System ");
                final boolean playable=target!=null&&!systemEvent&&(EventClip.trusted(event.clip)!=null||HistoryClipApi.validId(event.historyId));
                LinearLayout card=new LinearLayout(this);card.setOrientation(LinearLayout.HORIZONTAL);card.setGravity(Gravity.CENTER_VERTICAL);
                card.setPadding(dp(8),dp(5),dp(10),dp(5));
                LinearLayout.LayoutParams rowParams=new LinearLayout.LayoutParams(-1,dp(78));rowParams.topMargin=dp(5);root.addView(card,rowParams);
                card.setBackground(playable?focusBackground():shape(PANEL,0xff2a384c));
                if(playable){card.setFocusable(true);card.setClickable(true);card.setOnClickListener(v->showEventActions(event,target));}
                if(alerts.get("activityThumbnails",true)){
                    FrameLayout tile=new FrameLayout(this);tile.setBackground(shape(0xff101923,0xff2a384c));tile.setClipToOutline(true);
                    LinearLayout.LayoutParams tileParams=new LinearLayout.LayoutParams(dp(112),dp(64));tileParams.rightMargin=dp(14);card.addView(tile,tileParams);
                    ImageView placeholder=new ImageView(this);placeholder.setImageResource(systemEvent?R.drawable.ic_event_system:R.drawable.ic_event_camera);placeholder.setScaleType(ImageView.ScaleType.FIT_CENTER);
                    tile.addView(placeholder,new FrameLayout.LayoutParams(dp(26),dp(26),Gravity.CENTER));
                    ImageView image=new ImageView(this);image.setScaleType(ImageView.ScaleType.CENTER_CROP);image.setContentDescription("Event thumbnail");image.setVisibility(View.INVISIBLE);tile.addView(image,new FrameLayout.LayoutParams(-1,-1));
                    if(target!=null&&thumbnailRows.size()<8&&EventClip.thumbnailUrl(event.storageProvider,event.thumbnail)!=null)thumbnailRows.add(new ThumbRow(event,image,placeholder));
                }
                LinearLayout labels=new LinearLayout(this);labels.setOrientation(LinearLayout.VERTICAL);card.addView(labels,new LinearLayout.LayoutParams(0,-2,1));
                TextView title=text(event.kind,17,WHITE);title.setSingleLine(true);title.setEllipsize(android.text.TextUtils.TruncateAt.END);title.setTypeface(android.graphics.Typeface.DEFAULT,android.graphics.Typeface.BOLD);labels.addView(title);
                TextView subtitle=text((systemEvent?"":target!=null?target.name+"  ·  ":event.camera.isEmpty()?"Unknown camera  ·  ":event.camera+" (unavailable)  ·  ")+time+(!systemEvent&&!playable?"  ·  Recording unavailable":""),13,MUTED);subtitle.setSingleLine(true);subtitle.setEllipsize(android.text.TextUtils.TruncateAt.END);labels.addView(subtitle);
                if(playable){ImageView play=new ImageView(this);play.setImageResource(R.drawable.ic_event_play);play.setScaleType(ImageView.ScaleType.CENTER_INSIDE);play.setPadding(dp(9),dp(9),dp(9),dp(9));card.addView(play,new LinearLayout.LayoutParams(dp(38),dp(38)));card.setContentDescription(event.kind+" "+target.name+" "+time+" Play recording");}
            }
            if(displayed==0)root.addView(text("No matching events in the available history.",15,MUTED));
        }
        if(!thumbnailRows.isEmpty())queueActivityThumbnails(thumbnailRows,thumbGeneration);
    }
    private boolean thumbnailActive(int request,String session){
        return request==thumbnailGeneration&&visible&&session.equals(vault.sessionMarker());
    }
    private String thumbnailKey(VivintClient.History e){return e.panel+":"+e.device+":"+e.historyId+":"+e.time;}
    private void refreshMissingThumbnails(VivintClient.Overview value){
        ArrayList<ThumbRow> missing=new ArrayList<>();
        for(ThumbRow row:activeThumbnailRows){
            if(row.loaded)continue;
            for(VivintClient.History latest:value.events)if(thumbnailKey(latest).equals(thumbnailKey(row.event))){
                row.event=latest;
                if(EventClip.thumbnailUrl(latest.storageProvider,latest.thumbnail)!=null)missing.add(row);
                break;
            }
        }
        if(!missing.isEmpty())queueActivityThumbnails(missing,++thumbnailGeneration);
    }
    private void queueActivityThumbnails(List<ThumbRow> rows,int request){
        final List<ThumbRow> batch=new ArrayList<>(rows);
        thumbnailWorker.execute(()->{
            try{
                String session=vault.sessionMarker();
                if(session.isEmpty()||!thumbnailActive(request,session))return;
                ArrayList<VivintClient.History> events=new ArrayList<>();
                for(ThumbRow row:batch)events.add(row.event);
                Set<String> allowed=vault.use(c->c.recordingCamerasAllowed(events));
                if(!thumbnailActive(request,session))return;
                ui.post(()->{
                    if(!thumbnailActive(request,session)||!"activity".equals(screen)||viewUntil<=System.currentTimeMillis())return;
                    long now=SystemClock.elapsedRealtime();
                    for(ThumbRow row:batch){
                        if(row.loaded||!allowed.contains(row.event.panel+":"+row.event.device))continue;
                        String key=thumbnailKey(row.event);
                        android.graphics.Bitmap cached=thumbCache.get(key);
                        Long at=thumbTimes.get(key);
                        if(cached!=null&&at!=null&&now-at<=60000L){row.show(cached);continue;}
                        final VivintClient.History event=row.event;
                        thumbnailWorker.execute(()->{
                            try{
                                if(!thumbnailActive(request,session))return;
                                android.graphics.Bitmap bitmap=RecordingLoader.thumbnail(event,()->thumbnailActive(request,session),true);
                                ui.post(()->{
                                    if(!thumbnailActive(request,session)||!"activity".equals(screen)||viewUntil<=System.currentTimeMillis()){bitmap.recycle();return;}
                                    thumbCache.put(key,bitmap);if(thumbTimes.size()>=64)thumbTimes.clear();thumbTimes.put(key,SystemClock.elapsedRealtime());row.show(bitmap);
                                });
                            }catch(Exception ignored){}
                        });
                    }
                });
            }catch(Exception ignored){}
        });
    }
    private void showEventActions(VivintClient.History event,VivintClient.Camera camera){
        showEventLoading(event,false);
    }
    private void goLiveFromEvent(VivintClient.History event){
        for(VivintClient.Camera c:allCameras)if(c.key.equals(event.panel+":"+event.device)){singleReturn="grid";showSingle(c,preferredHd(c));return;}
        showGrid();
    }
    private void showEventLoading(VivintClient.History event,boolean download){
        if(!unlocked("event",event.camera+" · Recording",event.kind+" · "+EventTimestamp.display(event.time),false))return;
        LinearLayout stage=new LinearLayout(this);stage.setOrientation(LinearLayout.VERTICAL);stage.setGravity(Gravity.CENTER);
        stage.setBackground(shape(0xff101923,0xff2a384c));root.addView(stage,new LinearLayout.LayoutParams(-1,0,1));
        ProgressBar spinner=new ProgressBar(this);spinner.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(ACCENT));stage.addView(spinner,new LinearLayout.LayoutParams(dp(36),dp(36)));
        TextView message=text("Opening recorded footage",18,WHITE);message.setGravity(Gravity.CENTER);message.setPadding(dp(16),dp(12),dp(16),0);stage.addView(message,new LinearLayout.LayoutParams(-1,-2));
        LinearLayout bar=toolbar();
        Button back=tool(bar,"Back",this::showActivity);Button retry=tool(bar,"Retry",()->{if(!busy)showEventLoading(event,download);});tool(bar,"Go live",()->goLiveFromEvent(event));back.requestFocus();
        if(EventClip.trusted(event.clip)==null&&!HistoryClipApi.validId(event.historyId)){spinner.setVisibility(View.GONE);message.setText("No supported recording reference");status.setText("This event does not provide a usable recording reference.");retry.setVisibility(View.GONE);return;}
        if(download)loadEventClip(event,spinner,message,retry,back);else loadEventStream(event,spinner,message,retry,back);
    }
    private void showClipFailure(ProgressBar spinner,TextView message,Button retry,Button back,String error){
        busy=false;spinner.setVisibility(View.GONE);
        if("Clip gRPC: INVALID_ARGUMENT".equals(error)||"Clip gRPC: NOT_FOUND".equals(error)){
            if(retry.hasFocus())back.requestFocus();retry.setVisibility(View.GONE);
            message.setText("No compatible recording returned");status.setText("Vivint rejected this event recording request. Other events may still work.");
        }else{message.setText("Recording unavailable");status.setText(error+". Select Retry.");}
    }
    private void loadEventStream(VivintClient.History event,ProgressBar spinner,TextView message,Button retry,Button back){
        if(busy||!"event".equals(screen))return;
        busy=true;final int request=++clipRequest,g=generation;
        final SharedPreferences d=getSharedPreferences("alert_diagnostics",MODE_PRIVATE);
        final long began=SystemClock.elapsedRealtime();
        worker.execute(()->{
            String session=vault.sessionMarker();StringBuilder timings=new StringBuilder();
            try{
                String url=RecordingLoader.link(vault,event,()->request==clipRequest,
                    label->{d.edit().putString("clipRequestState",label).apply();ui.post(()->{if(current(g)&&request==clipRequest&&"event".equals(screen)){message.setText(label);}});},
                    line->{timings.append(line).append("\n");d.edit().putString("clipTiming",timings.toString()).apply();});
                ui.post(()->{if(!current(g)||request!=clipRequest||!"event".equals(screen)||!session.equals(vault.sessionMarker())||viewUntil<=System.currentTimeMillis())return;
                    busy=false;showStreamingRecording(event,url,began,timings.toString());});
            }catch(Exception e){String safe=RecordingLoader.safeError(e);d.edit().putString("clipRequestState",safe).apply();
                ui.post(()->{if(current(g)&&request==clipRequest&&"event".equals(screen)){showClipFailure(spinner,message,retry,back,safe);}});}
        });
    }
    @androidx.media3.common.util.UnstableApi
    private void showStreamingRecording(VivintClient.History event,String url,long began,String timings){
        if(EventClip.trusted(url)==null){showActivity();return;}
        if(!unlocked("recorded",event.camera+" · Recording",event.kind+" · "+EventTimestamp.display(event.time)+" · Not live",false))return;
        recordedEventMode=true;
        SharedPreferences d=getSharedPreferences("alert_diagnostics",MODE_PRIVATE);
        try{
            androidx.media3.exoplayer.ExoPlayer player=ProgressiveClip.create(this,false);
            streamPlayer=player;
            androidx.media3.ui.PlayerView view=new androidx.media3.ui.PlayerView(this);view.setUseController(false);view.setPlayer(player);view.setFocusable(false);
            root.addView(view,new LinearLayout.LayoutParams(-1,0,1));
            TextView position=text("Buffering recording…",13,MUTED);root.addView(position);
            SeekBar seek=new SeekBar(this);eventTimeline=seek;seek.setFocusable(true);seek.setBackground(focusBackground());seek.setPadding(dp(12),0,dp(12),0);seek.setEnabled(false);seek.setMax(1);seek.setKeyProgressIncrement(1000);root.addView(seek,new LinearLayout.LayoutParams(-1,dp(36)));
            LinearLayout bar=toolbar();Button back=tool(bar,"Back",this::showActivity);
            Button rewind=tool(bar,"10s",()->{if(player==streamPlayer)player.seekTo(Math.max(0,player.getCurrentPosition()-10000));});transportIcon(rewind,R.drawable.ic_playback_rewind,"10s");rewind.setContentDescription("Rewind 10 seconds");
            Button play=tool(bar,"Pause",()->{if(player!=streamPlayer)return;if(player.isPlaying())player.pause();else{if(player.getPlaybackState()==androidx.media3.common.Player.STATE_ENDED)player.seekTo(0);player.play();}});
            Button forward=tool(bar,"10s",()->{if(player==streamPlayer&&player.getDuration()>0)player.seekTo(Math.min(player.getDuration(),player.getCurrentPosition()+10000));});transportIcon(forward,R.drawable.ic_playback_forward,"10s");forward.setContentDescription("Forward 10 seconds");playIcon(play,true);
            Button audio=tool(bar,"Audio off",()->{if(player==streamPlayer)player.setVolume(player.getVolume()==0f?1f:0f);});
            Button speed=tool(bar,"1x",()->{if(player==streamPlayer){float current=player.getPlaybackParameters().speed;player.setPlaybackSpeed(current==1f?2f:current==2f?4f:1f);}});
            tool(bar,"Go live",()->goLiveFromEvent(event));
            seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener(){
                public void onProgressChanged(SeekBar b,int value,boolean fromUser){if(fromUser&&player==streamPlayer&&player.isCurrentMediaItemSeekable())player.seekTo(value);}
                public void onStartTrackingTouch(SeekBar b){}public void onStopTrackingTouch(SeekBar b){}
            });
            player.addListener(new androidx.media3.common.Player.Listener(){
                private boolean rendered;
                @Override public void onRenderedFirstFrame(){
                    if(player!=streamPlayer||rendered)return;rendered=true;
                    d.edit().putString("clipRequestState","Streaming playback started").putString("clipTiming",timings+"First rendered frame (total): "+(SystemClock.elapsedRealtime()-began)+" ms").apply();
                }
                @Override public void onPlayerError(androidx.media3.common.PlaybackException error){
                    if(player!=streamPlayer)return;
                    boolean blocked=false;
                    for(Throwable t=error;t!=null;t=t.getCause()){
                        if(t instanceof androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException){
                            int code=((androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException)t).responseCode;
                            if(code==401||code==403||code==404||code==429||(code>=300&&code<400))blocked=true;
                        }
                        if(t instanceof javax.net.ssl.SSLException)blocked=true;
                    }
                    d.edit().putString("clipRequestState","Streaming failed: "+error.getErrorCodeName()).apply();
                    if(!blocked&&!rendered){ui.post(()->{if(player==streamPlayer)showEventLoading(event,true);});}
                    else{status.setText("Playback interrupted. Go back and retry.");position.setText("Recording unavailable");}
                }
            });
            player.setVolume(0f);
            ProgressiveClip.setSource(player,url);
            player.prepare();player.play();back.requestFocus();
            playback.post(new Runnable(){public void run(){
                if(player!=streamPlayer)return;
                long duration=player.getDuration(),current=player.getCurrentPosition();
                boolean seekable=duration>0&&duration<Integer.MAX_VALUE&&player.isCurrentMediaItemSeekable();
                seek.setEnabled(seekable);if(seekable){seek.setMax((int)duration);seek.setProgress((int)Math.min(duration,current));}
                position.setText(player.getPlaybackState()==androidx.media3.common.Player.STATE_BUFFERING?"Buffering recording…":wallClock(event.time+current)+" (approx.) · "+playbackClock((int)current)+" / "+(duration>0?playbackClock((int)duration):"—"));
                playIcon(play,player.getPlayWhenReady()&&player.getPlaybackState()!=androidx.media3.common.Player.STATE_ENDED);audio.setText(player.getVolume()==0f?"Audio off":"Audio on");speed.setText(((int)player.getPlaybackParameters().speed)+"x");
                playback.postDelayed(this,500);
            }});
        }catch(RuntimeException|LinkageError e){showEventLoading(event,true);}
    }
    private void loadEventClip(VivintClient.History event,ProgressBar spinner,TextView loadingLabel,Button retry,Button back){
        if(busy||!"event".equals(screen))return;
        busy=true;status.setText("Requesting recording…");final int request=++clipRequest,g=generation;
        worker.execute(()->{
            java.io.File file=null;long started=SystemClock.elapsedRealtime();
            StringBuilder timings=new StringBuilder();
            SharedPreferences diagnostics=getSharedPreferences("alert_diagnostics",MODE_PRIVATE);
            try{
                String session=vault.sessionMarker();
                file=RecordingLoader.load(vault,event,new java.io.File(getCacheDir(),"event-clips"),()->clipRequest==request,
                    message->{diagnostics.edit().putString("clipRequestState",message).apply();
                        ui.post(()->{if(current(g)&&request==clipRequest&&"event".equals(screen)){loadingLabel.setText(message);}});},
                    message->{timings.append(message).append("\n");diagnostics.edit().putString("clipTiming",timings.toString()).apply();});
                final java.io.File ready=file;
                diagnostics.edit().putString("clipRequestState","Recording retrieved in "+(SystemClock.elapsedRealtime()-started)+" ms").apply();
                ui.post(()->{if(!current(g)||request!=clipRequest||!"event".equals(screen)||!session.equals(vault.sessionMarker())||viewUntil<=System.currentTimeMillis()){ready.delete();return;}busy=false;showRecordedClip(ready,true,event);});
            }catch(Exception e){if(file!=null)file.delete();String message=RecordingLoader.safeError(e);
                diagnostics.edit().putString("clipRequestState",message).apply();
                ui.post(()->{if(current(g)&&request==clipRequest&&"event".equals(screen)){showClipFailure(spinner,loadingLabel,retry,back,message);}});}
        });
    }
    private java.io.File recordingDirectory(){
        return getExternalFilesDir("recordings");
    }
    private boolean safeRecording(java.io.File file,java.io.File directory){
        if(file==null||directory==null||!file.isFile())return false;
        String name=file.getName().toLowerCase(Locale.ROOT);
        if(!name.endsWith(".mp4")&&!name.endsWith(".m4v"))return false;
        try{return file.getCanonicalFile().getParentFile().equals(directory.getCanonicalFile())&&file.length()>0;}
        catch(java.io.IOException e){return false;}
    }
    private void showImportedRecordings(){
        if(!unlocked("recordings","Imported recordings","Play existing clips exported from the Vivint app. Not direct camera DVR access.",true))return;
        java.io.File folder=recordingDirectory();
        if(folder==null){root.addView(text("TV recording folder is unavailable.",15,MUTED));button("Back to activity",this::showActivity);return;}
        root.addView(text("Copy an exported MP4 into this folder using your TV file transfer tool:",14,MUTED));
        TextView path=text(folder.getAbsolutePath(),13,ACCENT);path.setTextIsSelectable(false);root.addView(path);
        root.addView(text("Files are manually imported, not associated automatically with an event. On older Android versions other apps with storage access may be able to read these files. Remove exported clips when finished.",13,MUTED));
        button("Refresh recordings",this::showImportedRecordings);
        java.io.File[] found=folder.listFiles();
        ArrayList<java.io.File> clips=new ArrayList<>();
        if(found!=null)for(java.io.File file:found)if(safeRecording(file,folder))clips.add(file);
        clips.sort(Comparator.comparingLong(java.io.File::lastModified).reversed());
        if(clips.isEmpty())root.addView(text("No exported recordings yet. Copy an MP4 into the folder and refresh.",15,MUTED));
        for(int i=0;i<Math.min(clips.size(),100);i++){
            final java.io.File file=clips.get(i);
            button(file.getName()+" · "+String.format(Locale.US,"%.1f MB",file.length()/1048576.0),()->showRecordedClip(file));
        }
        button("Back to activity",this::showActivity);
    }
    private static String playbackClock(int milliseconds){
        int seconds=Math.max(0,milliseconds/1000);
        return String.format(Locale.US,"%d:%02d",seconds/60,seconds%60);
    }
    private void showRecordedClip(java.io.File clip){showRecordedClip(clip,false,null);}
    private void showRecordedClip(java.io.File clip,boolean direct,VivintClient.History event){
        if(!safeRecording(clip,direct?new java.io.File(getCacheDir(),"event-clips"):recordingDirectory())){if(direct){clip.delete();showActivity();}else showImportedRecordings();return;}
        if(!unlocked("recorded",event==null?"Recorded playback":event.camera+" · Recording",event==null?clip.getName()+" · Imported file":event.kind+" · "+EventTimestamp.display(event.time)+" · Not live",false)){if(direct)clip.delete();return;}
        if(direct)privateEventClip=clip;recordedEventMode=direct;
        recordedSpeed=1f;
        final int id=videoGeneration;
        final VideoView video=new VideoView(this);
        recordedVideo=video;recordedMuted=true;
        video.setFocusable(false);
        FrameLayout canvas=new FrameLayout(this);canvas.setBackgroundColor(Color.BLACK);
        canvas.addView(video,new FrameLayout.LayoutParams(-1,-1,Gravity.CENTER));
        root.addView(canvas,new LinearLayout.LayoutParams(-1,0,1));
        final TextView position=text("Loading recording…",13,MUTED);
        root.addView(position);
        final SeekBar timeline=new SeekBar(this);eventTimeline=timeline;timeline.setBackground(focusBackground());timeline.setPadding(dp(12),0,dp(12),0);
        timeline.setMax(1);timeline.setEnabled(false);timeline.setFocusable(true);
        timeline.setKeyProgressIncrement(1000);
        root.addView(timeline,new LinearLayout.LayoutParams(-1,dp(38)));
        LinearLayout controls=toolbar();
        Button back=tool(controls,"Back",direct?this::showActivity:this::showImportedRecordings);
        Button rewind=tool(controls,"-10 sec",()->seekRecorded(video,-10000));
        Button play=tool(controls,"Pause",()->{if(recordedVideo!=video||recordedPlayer==null)return;if(video.isPlaying()){video.pause();}else{if(video.getDuration()>0&&video.getCurrentPosition()>=video.getDuration()-500)video.seekTo(0);video.start();}});
        Button forward=tool(controls,"+10 sec",()->seekRecorded(video,10000));
        Button audio=tool(controls,"Audio off",()->{if(recordedVideo!=video||recordedPlayer==null)return;recordedMuted=!recordedMuted;recordedPlayer.setVolume(recordedMuted?0f:1f,recordedMuted?0f:1f);});
        Button speed=tool(controls,"1x",()->{
            if(recordedVideo!=video||recordedPlayer==null||!video.isPlaying())return;
            float next=recordedSpeed==1f?2f:recordedSpeed==2f?4f:1f;
            try{recordedPlayer.setPlaybackParams(recordedPlayer.getPlaybackParams().setSpeed(next));recordedSpeed=next;}
            catch(RuntimeException e){status.setText("Playback speed not supported by this TV.");}
        });
        tool(controls,event==null?"Cameras":"Go live",()->{
            if(event!=null)for(VivintClient.Camera c:allCameras)if(c.key.equals(event.panel+":"+event.device)){singleReturn="grid";showSingle(c,preferredHd(c));return;}
            showGrid();
        });
        transportIcon(rewind,R.drawable.ic_playback_rewind,"10s");rewind.setContentDescription("Rewind 10 seconds");transportIcon(forward,R.drawable.ic_playback_forward,"10s");forward.setContentDescription("Forward 10 seconds");playIcon(play,true);
        speed.setEnabled(false);
        rewind.setEnabled(false);play.setEnabled(false);forward.setEnabled(false);audio.setEnabled(false);
        timeline.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener(){
            public void onProgressChanged(SeekBar bar,int value,boolean fromUser){if(fromUser&&recordedVideo==video&&recordedPlayer!=null)video.seekTo(value);}
            public void onStartTrackingTouch(SeekBar bar){}
            public void onStopTrackingTouch(SeekBar bar){}
        });
        video.setOnPreparedListener(player->{
            if(id!=videoGeneration||recordedVideo!=video)return;
            recordedPlayer=player;player.setVolume(0f,0f);
            int duration=video.getDuration();
            timeline.setMax(Math.max(1,duration));timeline.setEnabled(duration>0);
            rewind.setEnabled(duration>0);forward.setEnabled(duration>0);play.setEnabled(true);audio.setEnabled(true);
            video.start();
            playback.post(new Runnable(){public void run(){
                if(id!=videoGeneration||recordedVideo!=video||recordedPlayer==null)return;
                int total=video.getDuration(),current=video.getCurrentPosition();
                timeline.setProgress(Math.max(0,current));
                position.setText((event==null?"RECORDED":wallClock(event.time+current)+" (approx.)")+" · "+playbackClock(current)+" / "+playbackClock(total));
                playIcon(play,video.isPlaying());
                audio.setText(recordedMuted?"Audio off":"Audio on");
                speed.setEnabled(video.isPlaying());speed.setText(((int)recordedSpeed)+"x");
                playback.postDelayed(this,500);
            }});
        });
        video.setOnCompletionListener(player->{if(recordedVideo==video){play.setText("Replay");position.setText("Recording complete");}});
        video.setOnErrorListener((player,what,extra)->{
            if(recordedVideo==video){recordedPlayer=null;position.setText("Unable to play this recording on the TV. Return and retry.");speed.setEnabled(false);
                timeline.setEnabled(false);rewind.setEnabled(false);play.setEnabled(false);forward.setEnabled(false);audio.setEnabled(false);}
            return true;
        });
        video.setVideoURI(Uri.fromFile(clip));back.requestFocus();
    }
    private void seekRecorded(VideoView video,int delta){
        if(recordedVideo!=video||recordedPlayer==null)return;
        int duration=video.getDuration();
        if(duration>0)video.seekTo((int)Math.max(0L,Math.min((long)duration,(long)video.getCurrentPosition()+delta)));
    }
    private void showRecordingRetrievalReport(){
        if(busy||!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        busy=true;status.setText("Inspecting nested event recording metadata…");final int g=generation;
        worker.execute(()->{
            try{
                VivintClient.Overview value=vault.use(client->client.overview(alerts.get("historyLocalTime",false)));
                String report=value.stats.recordingFields.retrievalReport();
                ui.post(()->{if(!current(g)||!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
                    busy=false;TextView details=text(report,15,WHITE);details.setPadding(dp(12),dp(8),dp(12),dp(8));
                    ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(details);
                    protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Recording retrieval investigation").setView(scroll).setPositiveButton("Close",null).show();
                    status.setText("Recording retrieval investigation ready.");});
            }catch(Exception e){ui.post(()->{if(current(g)&&"settings".equals(screen)){busy=false;status.setText("Recording metadata unavailable. Try again later.");}});}
        });
    }
    private void showEventRecordingReport(){
        if(busy||!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        busy=true;status.setText("Inspecting recent camera event metadata…");int g=generation;
        worker.execute(()->{
            try{
                VivintClient.Overview value=vault.use(client->client.overview(alerts.get("historyLocalTime",false)));
                String report=value.stats.recordingFields.report();
                ui.post(()->{
                    if(!current(g)||!"settings".equals(screen))return;
                    busy=false;TextView details=text(report,15,WHITE);details.setPadding(dp(12),dp(8),dp(12),dp(8));
                    ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(details);
                    protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Event recording capability report").setView(scroll).setPositiveButton("Close",null).show();
                    status.setText("Event recording capability report ready.");
                });
            }catch(Exception e){ui.post(()->{if(current(g)&&"settings".equals(screen)){busy=false;status.setText("Event metadata unavailable. Try again later.");}});}
        });
    }
    private void showRecordingDiagnostics(){
        if(busy)return;
        busy=true;status.setText("Reading recording capability fields…");
        int g=generation;
        worker.execute(()->{
            try{
                String report=vault.use(VivintClient::recordingDiagnostics);
                ui.post(()->{
                    if(!current(g)||!"settings".equals(screen))return;
                    busy=false;
                    TextView details=new TextView(this);details.setText(report);details.setTextColor(WHITE);
                    details.setTextSize(12);details.setTypeface(android.graphics.Typeface.MONOSPACE);details.setPadding(dp(15),dp(12),dp(15),dp(12));
                    ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(details);
                    protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Camera recording & storage health")
                        .setView(scroll).setPositiveButton("Close",null).show();
                    status.setText("Read-only recording capability report ready.");
                });
            }catch(Exception e){ui.post(()->{if(current(g)&&"settings".equals(screen)){busy=false;status.setText("Recording diagnostics unavailable.");}});}
        });
    }
    private void showRecordingStatus(){
        if(busy)return;
        busy=true;status.setText("Checking for a compatible Smart Drive…");int g=generation;
        worker.execute(()->{
            try{
                VivintClient.Overview value=vault.use(client->client.overview(alerts.get("historyLocalTime",false)));
                ui.post(()->{
                    if(!current(g)||!"settings".equals(screen))return;
                    busy=false;overview=value;overviewAt=SystemClock.elapsedRealtime();
                    status.setText(value.dvr?"Smart Drive service found. Secure recorded playback still requires implementation.":"No compatible Smart Drive service reported by Vivint. Live video is available.");
                });
            }catch(Exception e){ui.post(()->{if(current(g)&&"settings".equals(screen)){busy=false;status.setText("Recording compatibility could not be checked.");}});}
        });
    }
    private void showChangePin(){
        if(settingsUntil<=SystemClock.elapsedRealtime()){settingsCategory="Security";verifySettings();return;}
        if(!unlocked("changePin","Change PIN","Verify your current PIN.",true))return;
        ui.removeCallbacks(settingsExpiry);ui.postDelayed(settingsExpiry,Math.max(1,settingsUntil-SystemClock.elapsedRealtime()));
        pinStep("Current PIN","Step 1 of 3 · Enter your current PIN.","Current PIN","Continue",old->showNewPinStep(old),this::showSettings);
    }
    private void showNewPinStep(String old){
        if(settingsUntil<=SystemClock.elapsedRealtime()){verifySettings();return;}
        pinStep("New PIN","Step 2 of 3 · Choose a new six-digit PIN.","New PIN","Continue",next->showChangePinConfirm(old,next,""),this::showChangePin);
    }
    private void showChangePinConfirm(String old,String next,String message){
        if(settingsUntil<=SystemClock.elapsedRealtime()){verifySettings();return;}
        pinStep("Confirm new PIN",message.isEmpty()?"Step 3 of 3 · Re-enter your new PIN.":message,"Confirm PIN","Save new PIN",again->{
            if(!next.equals(again)){showChangePinConfirm(old,next,"PINs do not match. Try again.");return;}
            busy=true;pinBack=null;authFeedback("Updating PIN…",true);int g=generation;
            worker.execute(()->{
                try{long until=vault.changePin(old,next);ui.post(()->{
                    if(!current(g)||!"changePin".equals(screen))return;
                    busy=false;grantAfterPin(until);settingsUntil=SystemClock.elapsedRealtime()+300000L;showSettings();status.setText("PIN changed successfully. Your session expiration is unchanged.");
                });}catch(Exception e){String error=safe(e);ui.post(()->{
                    if(!current(g)||!"changePin".equals(screen))return;busy=false;
                    if(!vault.exists()||error.contains("Locked for five minutes")||error.contains("PIN locked"))lock(error);
                    else{showChangePin();status.setText(error);}
                });}
            });
        },()->showNewPinStep(old));
    }
    @Override public void onBackPressed(){
        if("login".equals(screen)&&loginEditor){hideKeyboard();showLoginForm("");return;}
        if(("enroll".equals(screen)||"changePin".equals(screen))&&pinBack!=null&&!busy){pinBack.run();return;}
        if("single".equals(screen)){leaveSingle();return;}
        if("recorded".equals(screen)){if(recordedEventMode||privateEventClip!=null)showActivity();else showImportedRecordings();return;}
        if("event".equals(screen)){showActivity();return;}
        if("recordings".equals(screen)){showActivity();return;}
        if("list".equals(screen)||"settings".equals(screen)||"activity".equals(screen)||"manage".equals(screen)){showGrid();return;}
        if("settingsPin".equals(screen)){if(!busy)showGrid();return;}
        if("changePin".equals(screen)){if(!busy)showSettings();return;}
        if("refresh".equals(screen)){generation++;busy=false;showGrid();return;}
        if("grid".equals(screen)){finish();return;}
        if("mfa".equals(screen)||"enroll".equals(screen)){lock("");return;}
        super.onBackPressed();
    }

}

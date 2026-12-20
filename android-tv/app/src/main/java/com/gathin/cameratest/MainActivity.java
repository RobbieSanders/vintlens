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

public final class MainActivity extends DiagnosticsDialogs {
    void receiveIntent(Intent intent){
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
    void suspendView(){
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
    void beginPermissionTrip(){
        permissionTrip=true;permissionTripUntil=SystemClock.elapsedRealtime()+120000L;
    }
    void openOverlaySettings(){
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
        if(settingsUntil>SystemClock.elapsedRealtime()&&("settings".equals(screen)||"manage".equals(screen)||"changePin".equals(screen))){
            settingsUntil=SystemClock.elapsedRealtime()+300000L;
            ui.removeCallbacks(settingsExpiry);
            ui.postDelayed(settingsExpiry,300000L);
        }
    }
    boolean unlockedScreen(){
        return sessionUntil>0&&("settingsPin".equals(screen)||"grid".equals(screen)||"single".equals(screen)||"list".equals(screen)||"settings".equals(screen)||"changePin".equals(screen)||"refresh".equals(screen)||"activity".equals(screen)||"manage".equals(screen)||"recordings".equals(screen)||"recorded".equals(screen)||"event".equals(screen));
    }
    void resetIdle(){
        ui.removeCallbacks(idle);
        long left=Math.min(sessionUntil,viewUntil)-System.currentTimeMillis();
        if(left<=0||!vault.exists()){expireView();return;}
        ui.postDelayed(idle,alerts.get("idleLock",false)?Math.min(left,SecurityPolicy.IDLE_MS):left);
    }
    void invalidate(){
        loginEmail="";loginPassword="";loginEditor=false;renewing=false;setupStep=0;pinBack=null;generation++;busy=false;ui.removeCallbacks(idle);ui.removeCallbacks(settingsExpiry);ui.removeCallbacks(activityRefresh);closeProtectedDialog();releaseAll();
        cameras.clear();allCameras.clear();overview=null;overviewAt=0;thumbCache.evictAll();thumbTimes.clear();
        if(pending!=null){pending.clear();pending=null;}
    }
    void expireView(){
        boolean exit=notificationOnly;
        invalidate();sessionUntil=0;viewUntil=0;settingsUntil=0;notificationOnly=false;notificationEntry=false;targetCamera=null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if(exit){finish();return;}
        if(!isFinishing()&&!isDestroyed())entry("PIN authorization expired.");
    }
    void lock(String message){
        permissionTrip=false;permissionTripUntil=0;vault.revokeAccess();
        invalidate();sessionUntil=0;viewUntil=0;settingsUntil=0;notificationOnly=false;notificationEntry=false;targetCamera=null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if(!isFinishing()&&!isDestroyed())entry(message);
    }
    void entry(String message){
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
    void grantAfterPin(long until){
        sessionUntil=until;long remembered=normalGrant();
        viewUntil=remembered>0?remembered:until;notificationOnly=false;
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
    @Override public void onBackPressed(){
        if("login".equals(screen)&&loginEditor){hideKeyboard();showLoginForm("");return;}
        if(("enroll".equals(screen)||"changePin".equals(screen))&&pinBack!=null&&!busy){pinBack.run();return;}
        if("single".equals(screen)){leaveSingle();return;}
        if("recorded".equals(screen)){if(recordedEventMode||privateEventClip!=null)showActivity();else showImportedRecordings();return;}
        if("event".equals(screen)){showActivity();return;}
        if("recordings".equals(screen)){showActivity();return;}
        if("settings".equals(screen)&&setupStep>0){setupStep--;showSettings();return;}
        if("list".equals(screen)||"settings".equals(screen)||"activity".equals(screen)||"manage".equals(screen)){showGrid();return;}
        if("settingsPin".equals(screen)){if(!busy)showGrid();return;}
        if("changePin".equals(screen)){if(!busy)showSettings();return;}
        if("refresh".equals(screen)){generation++;busy=false;showGrid();return;}
        if("grid".equals(screen)){finish();return;}
        if(renewing&&("login".equals(screen)||"mfa".equals(screen))){if(!busy)cancelRenew();return;}
        if("mfa".equals(screen)||"enroll".equals(screen)){lock("");return;}
        super.onBackPressed();
    }
}

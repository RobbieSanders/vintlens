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

/** Single camera screen. */
abstract class LiveScreen extends DvrController {
    void leaveSingle(){
        if("exit".equals(singleReturn)||notificationOnly){finish();return;}
        if("list".equals(singleReturn))showList();else showGrid();
    }
    boolean preferredHd(VivintClient.Camera camera){
        return hdAvailable(camera)&&getPreferences(MODE_PRIVATE).getBoolean("singleHD:"+camera.key,false);
    }
    /** HD is offered when the camera has an HD stream that has not failed every attempt in the last 30 days. */
    boolean hdAvailable(VivintClient.Camera camera){
        boolean hasHd=false,hasSd=false;
        for(VivintClient.Stream s:camera.streams){if(s.label.startsWith("HD"))hasHd=true;else hasSd=true;}
        if(!hasHd)return false;
        long failed=getPreferences(MODE_PRIVATE).getLong("hdUnavailable:"+camera.key,0);
        return !hasSd||failed==0||System.currentTimeMillis()-failed>30L*24*60*60*1000;
    }
    void markHdUnavailable(VivintClient.Camera camera){
        getPreferences(MODE_PRIVATE).edit().putLong("hdUnavailable:"+camera.key,System.currentTimeMillis()).putBoolean("singleHD:"+camera.key,false).apply();
    }
    void resetHdChecks(){
        SharedPreferences prefs=getPreferences(MODE_PRIVATE);SharedPreferences.Editor e=prefs.edit();
        for(String key:prefs.getAll().keySet())if(key.startsWith("hdUnavailable:"))e.remove(key);
        e.apply();
    }
    void rememberQuality(VivintClient.Camera camera,boolean hd){
        getPreferences(MODE_PRIVATE).edit().putBoolean("singleHD:"+camera.key,hd).apply();
    }
    void showSingle(VivintClient.Camera camera,boolean hd){singleFocus=0;showSingle(camera,hd,false);}
    void showSingle(VivintClient.Camera camera,boolean hd,boolean audio){
        showSingle(camera,hd,audio,false);
    }
    void showSingle(VivintClient.Camera camera,boolean hd,boolean audio,boolean enableDvr){
        if(!unlocked("single",camera.name,"Connecting to live camera…",false))return;
        activeCamera=camera;activeHd=hd;activeAudio=audio;dvrEnabled=enableDvr&&!notificationOnly;controlsHidden=false;
        liveOpenedAt=SystemClock.elapsedRealtime();liveTimingReported=false;
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("liveTiming","Connecting to live camera").apply();
        liveHistory("Opening "+camera.name+" · "+(hd?"HD":"SD")+(enableDvr?" · DVR":""));
        ignoreConfirmUntil=SystemClock.uptimeMillis()+250;
        LinearLayout bar=new LinearLayout(this);bar.setOrientation(LinearLayout.HORIZONTAL);bar.setPadding(dp(4),dp(4),dp(4),dp(4));bar.setBackground(glass());singleBar=bar;
        Button prev=tool(bar,"‹ Prev",()->stepCamera(-1));prev.setEnabled(!notificationOnly);prev.setFocusable(!notificationOnly);prev.setContentDescription("Previous camera");
        Button next=tool(bar,"Next ›",()->stepCamera(1));next.setEnabled(!notificationOnly);next.setFocusable(!notificationOnly);next.setContentDescription("Next camera");
        if(hdAvailable(camera))qualityButton=tool(bar,hd?"HD":"SD",()->{boolean nextHd=!activeHd;rememberQuality(camera,nextHd);showSingle(camera,nextHd,activeAudio,dvrEnabled);});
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
    void showLiveOptions(VivintClient.Camera camera){
        if(!"single".equals(screen)||activeCamera!=camera)return;
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Camera options")
            .setItems(new String[]{"Reconnect"},(d,i)->{
                if("single".equals(screen)&&activeCamera==camera)showSingle(camera,activeHd,activeAudio,dvrEnabled);
            }).setNegativeButton("Cancel",null).show();
    }
    void revealControls(){
        if(singleBar==null)return;
        singleBar.setVisibility(View.VISIBLE);if(shiftControls!=null)shiftControls.setVisibility(View.VISIBLE);controlsHidden=false;
        if(singleBar.getChildCount()>0)singleBar.getChildAt(Math.min(singleFocus,singleBar.getChildCount()-1)).requestFocus();
    }
    void stepCamera(int delta){
        if(notificationOnly||!"single".equals(screen)||activeCamera==null||allCameras.isEmpty())return;
        int index=allCameras.indexOf(activeCamera);
        int next=(Math.max(0,index)+delta+allCameras.size())%allCameras.size();
        VivintClient.Camera camera=allCameras.get(next);
        int visibleIndex=cameras.indexOf(camera);
        if(visibleIndex>=0){selectedIndex=visibleIndex;gridPage=visibleIndex/capacity();}
        showSingle(camera,preferredHd(camera),false);
    }
}

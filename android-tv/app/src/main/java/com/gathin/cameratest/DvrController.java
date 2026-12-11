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

/** Local DVR (time-shift) controls for the single camera screen. */
abstract class DvrController extends CameraScreens {
    void toggleLocalDvr(){
        if(!"single".equals(screen)||notificationOnly||activeCamera==null)return;
        if(dvrEnabled){leaveDvr("");return;}
        dvrEnabled=true;dvrFailure="";shiftUnavailable=false;followDvrLive=true;
        updateDvrUi();status.setText("Starting DVR · Waiting for recorded video…");
        int id=videoGeneration;
        playback.postDelayed(()->{if(id==videoGeneration&&dvrEnabled&&timeShift==null)beginTimeShift(activeCamera);},100L);
    }
    void updateDvrUi(){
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
    int bufferMinutes(){
        int value=securityPrefs().getInt("dvrRetentionMinutes",5);
        return value==5||value==10||value==15||value==30||value==60?value:5;
    }
    void chooseBufferDuration(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        int[] minutes={5,10,15,30,60};String[] labels={"5 minutes","10 minutes","15 minutes","30 minutes","60 minutes"};
        int selected=0;for(int i=0;i<minutes.length;i++)if(minutes[i]==bufferMinutes())selected=i;
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Local DVR retention")
            .setSingleChoiceItems(labels,selected,(d,i)->{
                if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){securityPrefs().edit().putInt("dvrRetentionMinutes",minutes[i]).apply();d.dismiss();showSettings();}else d.dismiss();
            }).setNegativeButton("Cancel",null).show();
    }
    String wallClock(long time){return time>0?android.text.format.DateFormat.format("h:mm:ss a",time).toString():"--:--";}
    void transportIcon(Button button,int icon,String label){
        android.graphics.drawable.Drawable drawable=getDrawable(icon);if(drawable!=null){drawable.setBounds(0,0,dp(20),dp(20));button.setCompoundDrawables(drawable,null,null,null);button.setCompoundDrawablePadding(dp(5));}
        button.setText(label);button.setGravity(Gravity.CENTER);button.setContentDescription(label);
    }
    void playIcon(Button button,boolean playing){String label=playing?"Pause":"Play";if(label.equals(button.getTag()))return;button.setCompoundDrawables(null,null,null,null);button.setText(playing?"Ⅱ":"▶");button.setTextSize(22);button.setGravity(Gravity.CENTER);button.setContentDescription(label);button.setTag(label);}
    void attachTimeShiftControls(VivintClient.Camera camera,FrameLayout frame,LinearLayout mainBar,boolean floating){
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
    void cancelShiftSeek(){playback.removeCallbacks(commitShiftSeek);queuedShiftBehind=-1;shiftTouch=false;}
    void commitQueuedShift(){
        long behind=queuedShiftBehind;queuedShiftBehind=-1;
        if(behind<0||!dvrEnabled||timeShift==null||!timeShift.ready()||!"single".equals(screen))return;
        if(behind<=500L)returnToLive();else requestReplay(behind,false);
    }
    void liveConnected(VivintClient.Camera camera,boolean hd,int attempt,boolean frameConfirmed){
        if(!"single".equals(screen)||shiftReplay)return;
        long now=SystemClock.elapsedRealtime();
        if(!liveTimingReported){
            liveTimingReported=true;
            getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("liveTiming",
                (frameConfirmed?"First displayed frame observed":"Video output ready (frame timing unavailable)")+
                ": "+Math.max(0,now-liveOpenedAt)+" ms · Current connection: "+Math.max(0,now-liveAttemptAt)+" ms · "+
                (hd?"HD":"SD")+" · Attempt "+(attempt+1)+" · Network cache "+(attempt==0?500:1000)+" ms").apply();
            liveHistory(camera.name+" · "+(hd?"HD":"SD")+" · first picture after "+Math.max(0,now-liveOpenedAt)+" ms (attempt "+(attempt+1)+")");
        }
    }
    void beginTimeShift(VivintClient.Camera camera){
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
    void pollShift(TimeShiftRecorder recorder,int id){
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
    long availableShift(){
        if(timeShift==null||shiftPlayer==null||!shiftPlayer.isCurrentMediaItemSeekable())return 0;
        return Math.max(0,shiftPlayer.getDuration());
    }
    long behindShift(){
        if(shiftPlayer==null)return 0;
        if(pendingShiftBehind>=0)return pendingShiftBehind;
        return Math.max(0,availableShift()-shiftPlayer.getCurrentPosition());
    }
    long dvrLivePosition(){
        if(shiftPlayer==null)return 0;
        androidx.media3.common.Timeline timeline=shiftPlayer.getCurrentTimeline();
        if(!timeline.isEmpty()){
            long position=timeline.getWindow(0,new androidx.media3.common.Timeline.Window()).getDefaultPositionMs();
            if(position>=0)return Math.min(availableShift(),position);
        }
        return Math.max(0,availableShift()-6000L);
    }
    void updateShiftControls(){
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
    long shiftWindowStart(){
        if(shiftPlayer!=null){androidx.media3.common.Timeline timeline=shiftPlayer.getCurrentTimeline();if(!timeline.isEmpty()){
            androidx.media3.common.Timeline.Window window=timeline.getWindow(0,new androidx.media3.common.Timeline.Window());if(window.windowStartTimeMs>0)return window.windowStartTimeMs;
        }}
        return timeShift==null?0:timeShift.windowStart();
    }
    void moveBehind(long delta){
        if(shiftPlayer==null)return;
        long behind=Math.max(0,Math.min(availableShift(),(followDvrLive?0:behindShift())+delta));
        if(behind<=500L)returnToLive();else requestReplay(behind,false);
    }
    void stopLiveVideo(){
        liveEpoch++;
        for(Slot slot:players)slot.close();players.clear();
        if(vlc!=null){try{vlc.release();}catch(RuntimeException ignored){}vlc=null;}
        if(liveVideoFrame!=null)liveVideoFrame.removeAllViews();
        shiftLoading=null;
    }
    void showShiftSpinner(boolean show){
        if(liveVideoFrame==null)return;
        if(shiftLoading==null&&show){
            shiftLoading=new ProgressBar(this);shiftLoading.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(ACCENT));shiftLoading.setFocusable(false);
            liveVideoFrame.addView(shiftLoading,new FrameLayout.LayoutParams(dp(38),dp(38),Gravity.CENTER));
        }
        if(shiftLoading!=null)shiftLoading.setVisibility(show?View.VISIBLE:View.GONE);
    }
    @androidx.media3.common.util.UnstableApi
    void openContinuousDvr(){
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
    void requestReplay(long behind,boolean pause){
        if(!dvrEnabled||shiftPlayer==null||timeShift==null)return;
        followDvrLive=false;pendingShiftBehind=Math.max(0,behind);pendingShiftPause=pause;
        applyPendingShift();updateShiftControls();
    }
    void applyPendingShift(){
        if(shiftPlayer==null||pendingShiftBehind<0||availableShift()<=0)return;
        long target=Math.max(0,Math.min(dvrLivePosition(),availableShift()-pendingShiftBehind));
        boolean pause=pendingShiftPause;pendingShiftBehind=-1;
        shiftPlayer.seekTo(target);
        if(pause)shiftPlayer.pause();else shiftPlayer.play();
    }
    void returnToLive(){
        cancelShiftSeek();
        if(!dvrEnabled||shiftPlayer==null)return;
        pendingShiftBehind=-1;followDvrLive=true;shiftPlayer.seekToDefaultPosition();shiftPlayer.play();updateShiftControls();
    }
    void leaveDvr(String reason){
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
}

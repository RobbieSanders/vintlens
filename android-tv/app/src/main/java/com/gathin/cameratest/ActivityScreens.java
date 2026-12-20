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

/** Activity history, event clips and imported recordings. */
abstract class ActivityScreens extends LiveScreen {
    void loadOverview(boolean force){
        if(overviewLoading||!unlockedScreen()||(!force&&overview!=null&&SystemClock.elapsedRealtime()-overviewAt<60000))return;
        overviewLoading=true;int g=generation;
        worker.execute(()->{
            try{
                VivintClient.Overview value=vault.use(client->client.overview(alerts.get("historyLocalTime",false)));
                if(value.historyAvailable)pruneThumbDiskCache(value,vault.sessionMarker());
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
    void showActivity(){
        if(!unlocked("activity","Recent activity","Select a camera event to play its recording or view live.",true))return;
        renderActivity();loadOverview(true);
        ui.removeCallbacks(activityRefresh);ui.postDelayed(activityRefresh,60000L);
    }
    boolean sameHistory(VivintClient.Overview a,VivintClient.Overview b){
        if(a.historyAvailable!=b.historyAvailable||a.events.size()!=b.events.size()||!a.stats.report().equals(b.stats.report()))return false;
        for(int i=0;i<a.events.size();i++){
            VivintClient.History x=a.events.get(i),y=b.events.get(i);
            if(x.time!=y.time||!x.kind.equals(y.kind)||!x.camera.equals(y.camera))return false;
        }
        return true;
    }
    String activitySummary(){
        return overview==null?"Loading activity…":overview.arm+" · History as of "+android.text.format.DateFormat.format("h:mm a",System.currentTimeMillis()-(SystemClock.elapsedRealtime()-overviewAt))+" · Auto refresh: 60s";
    }
    void activityFilter(String title,String[] values,java.util.function.Consumer<String> setter){
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle(title).setItems(values,(d,i)->{if("activity".equals(screen)){setter.accept(values[i]);renderActivity();}}).setNegativeButton("Cancel",null).show();
    }
    LinearLayout activityToolbar(){
        LinearLayout bar=new LinearLayout(this);bar.setOrientation(LinearLayout.HORIZONTAL);bar.setClipChildren(false);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,dp(42));p.topMargin=dp(5);p.bottomMargin=dp(7);root.addView(bar,p);return bar;
    }
    void renderActivity(){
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
                    if(target!=null&&thumbnailRows.size()<24&&EventClip.thumbnailUrl(event.storageProvider,event.thumbnail)!=null)thumbnailRows.add(new ThumbRow(event,image,placeholder));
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
    boolean thumbnailActive(int request,String session){
        return request==thumbnailGeneration&&visible&&session.equals(vault.sessionMarker());
    }
    String thumbnailKey(VivintClient.History e){return e.panel+":"+e.device+":"+e.historyId+":"+e.time;}
    java.io.File thumbCacheDir(){return new java.io.File(getCacheDir(),"activity-thumbs");}
    java.io.File thumbCacheFile(VivintClient.History e,String session){return new java.io.File(thumbCacheDir(),AlertExtras.hash(session+"|"+thumbnailKey(e))+".jpg");}
    void pruneThumbDiskCache(VivintClient.Overview value,String session){
        if(session==null||session.isEmpty())return;
        java.io.File dir=thumbCacheDir();
        java.io.File[] files=dir.listFiles();
        if(files==null||files.length==0)return;
        Set<String> keep=new HashSet<>();
        for(VivintClient.History e:value.events)keep.add(AlertExtras.hash(session+"|"+thumbnailKey(e))+".jpg");
        for(java.io.File f:files)if(f.isFile()&&!keep.contains(f.getName()))f.delete();
    }
    void refreshMissingThumbnails(VivintClient.Overview value){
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
    void queueActivityThumbnails(List<ThumbRow> rows,int request){
        final List<ThumbRow> batch=new ArrayList<>(rows);
        thumbnailWorker.execute(()->{
            try{
                String session=vault.sessionMarker();
                if(session.isEmpty()||!thumbnailActive(request,session))return;
                ArrayList<ThumbRow> missing=new ArrayList<>();
                for(ThumbRow row:batch){
                    if(row.loaded)continue;
                    String key=thumbnailKey(row.event);
                    android.graphics.Bitmap cached=thumbCache.get(key);
                    if(cached!=null){
                        final android.graphics.Bitmap hit=cached;
                        ui.post(()->{if(thumbnailActive(request,session)&&"activity".equals(screen)&&viewUntil>System.currentTimeMillis())row.show(hit);});
                        continue;
                    }
                    java.io.File disk=thumbCacheFile(row.event,session);
                    if(disk.isFile()){
                        android.graphics.Bitmap fromDisk=android.graphics.BitmapFactory.decodeFile(disk.getAbsolutePath());
                        if(fromDisk!=null){
                            ui.post(()->{
                                if(!thumbnailActive(request,session)||!"activity".equals(screen)||viewUntil<=System.currentTimeMillis()){fromDisk.recycle();return;}
                                thumbCache.put(key,fromDisk);row.show(fromDisk);
                            });
                            continue;
                        }
                    }
                    missing.add(row);
                }
                if(missing.isEmpty()||!thumbnailActive(request,session))return;
                ArrayList<VivintClient.History> events=new ArrayList<>();
                for(ThumbRow row:missing)events.add(row.event);
                Set<String> allowed=vault.use(c->c.recordingCamerasAllowed(events));
                if(!thumbnailActive(request,session))return;
                for(ThumbRow row:missing){
                    if(row.loaded||!allowed.contains(row.event.panel+":"+row.event.device))continue;
                    final VivintClient.History event=row.event;
                    final String key=thumbnailKey(event);
                    thumbnailWorker.execute(()->{
                        try{
                            if(!thumbnailActive(request,session))return;
                            android.graphics.Bitmap bitmap=RecordingLoader.thumbnail(event,()->thumbnailActive(request,session),true);
                            try{
                                java.io.File dir=thumbCacheDir();if(dir.isDirectory()||dir.mkdirs()){
                                    try(java.io.FileOutputStream out=new java.io.FileOutputStream(thumbCacheFile(event,session))){
                                        bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG,85,out);
                                    }
                                }
                            }catch(Exception ignored){}
                            ui.post(()->{
                                if(!thumbnailActive(request,session)||!"activity".equals(screen)||viewUntil<=System.currentTimeMillis()){bitmap.recycle();return;}
                                thumbCache.put(key,bitmap);row.show(bitmap);
                            });
                        }catch(Exception ignored){}
                    });
                }
            }catch(Exception ignored){}
        });
    }
    void showEventActions(VivintClient.History event,VivintClient.Camera camera){
        showEventLoading(event,false);
    }
    void goLiveFromEvent(VivintClient.History event){
        for(VivintClient.Camera c:allCameras)if(c.key.equals(event.panel+":"+event.device)){singleReturn="grid";showSingle(c,preferredHd(c));return;}
        showGrid();
    }
    VivintClient.History neighborPlayableEvent(VivintClient.History current,int delta){
        if(current==null||overview==null||overview.events.isEmpty())return null;
        ArrayList<VivintClient.History> playable=new ArrayList<>();
        for(VivintClient.History e:overview.events){
            if(e.kind.startsWith("System "))continue;
            boolean hasCam=false;
            for(VivintClient.Camera c:allCameras)if(c.key.equals(e.panel+":"+e.device)){hasCam=true;break;}
            if(hasCam&&(EventClip.trusted(e.clip)!=null||HistoryClipApi.validId(e.historyId)))playable.add(e);
        }
        int idx=-1;
        for(int i=0;i<playable.size();i++)if(thumbnailKey(playable.get(i)).equals(thumbnailKey(current))){idx=i;break;}
        int next=idx+delta;
        return idx>=0&&next>=0&&next<playable.size()?playable.get(next):null;
    }
    void showEventLoading(VivintClient.History event,boolean download){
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
    void showClipFailure(ProgressBar spinner,TextView message,Button retry,Button back,String error){
        busy=false;spinner.setVisibility(View.GONE);
        if("Clip gRPC: INVALID_ARGUMENT".equals(error)||"Clip gRPC: NOT_FOUND".equals(error)){
            if(retry.hasFocus())back.requestFocus();retry.setVisibility(View.GONE);
            message.setText("No compatible recording returned");status.setText("Vivint rejected this event recording request. Other events may still work.");
        }else{message.setText("Recording unavailable");status.setText(error+". Select Retry.");}
    }
    void loadEventStream(VivintClient.History event,ProgressBar spinner,TextView message,Button retry,Button back){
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
    void showStreamingRecording(VivintClient.History event,String url,long began,String timings){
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
            final VivintClient.History newerEvent=neighborPlayableEvent(event,-1);
            final VivintClient.History olderEvent=neighborPlayableEvent(event,1);
            Button newer=tool(bar,"‹ Newer",()->{if(newerEvent!=null)showEventLoading(newerEvent,false);});newer.setEnabled(newerEvent!=null);newer.setFocusable(newerEvent!=null);
            Button older=tool(bar,"Older ›",()->{if(olderEvent!=null)showEventLoading(olderEvent,false);});older.setEnabled(olderEvent!=null);older.setFocusable(olderEvent!=null);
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
    void loadEventClip(VivintClient.History event,ProgressBar spinner,TextView loadingLabel,Button retry,Button back){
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
    java.io.File recordingDirectory(){
        return getExternalFilesDir("recordings");
    }
    boolean safeRecording(java.io.File file,java.io.File directory){
        if(file==null||directory==null||!file.isFile())return false;
        String name=file.getName().toLowerCase(Locale.ROOT);
        if(!name.endsWith(".mp4")&&!name.endsWith(".m4v"))return false;
        try{return file.getCanonicalFile().getParentFile().equals(directory.getCanonicalFile())&&file.length()>0;}
        catch(java.io.IOException e){return false;}
    }
    void showImportedRecordings(){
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
    void showRecordedClip(java.io.File clip){showRecordedClip(clip,false,null);}
    void showRecordedClip(java.io.File clip,boolean direct,VivintClient.History event){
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
        if(event!=null){
            final VivintClient.History newerEvent=neighborPlayableEvent(event,-1);
            final VivintClient.History olderEvent=neighborPlayableEvent(event,1);
            Button newer=tool(controls,"‹ Newer",()->{if(newerEvent!=null)showEventLoading(newerEvent,false);});newer.setEnabled(newerEvent!=null);newer.setFocusable(newerEvent!=null);
            Button older=tool(controls,"Older ›",()->{if(olderEvent!=null)showEventLoading(olderEvent,false);});older.setEnabled(olderEvent!=null);older.setFocusable(olderEvent!=null);
        }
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
    void seekRecorded(VideoView video,int delta){
        if(recordedVideo!=video||recordedPlayer==null)return;
        int duration=video.getDuration();
        if(duration>0)video.seekTo((int)Math.max(0L,Math.min((long)duration,(long)video.getCurrentPosition()+delta)));
    }
}

package com.gathin.cameratest;

import android.content.Context;
import android.net.Uri;
import android.os.SystemClock;
import org.videolan.libvlc.LibVLC;
import org.videolan.libvlc.Media;
import org.videolan.libvlc.MediaPlayer;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;

final class TimeShiftRecorder implements AutoCloseable {
    static final long MIN_FREE=256L*1024*1024;
    private final File dir,index,playbackIndex;
    private final int maxSegments;
    private final long retentionMs;
    private final long maxBytes;
    private final boolean liveMode,recordEnabled;
    private LiveFrameSource liveFrames;
    private boolean liveAttached;
    private LibVLC vlc;
    private MediaPlayer player;
    private Media media;
    private volatile boolean failed,closed;
    private final long createdAt=SystemClock.elapsedRealtime();
    private long lastProgress=createdAt,lastSequence=-1;
    private volatile long availableMs,bytes,windowStart;
    private volatile int manifestSegments,fileSegments,completedSegments;
    private volatile String recordingStatus="Waiting for first completed segment";
    private volatile String healthNote="Waiting for first segment";
    private final Map<Long,Long> segmentTimes=new HashMap<>();
    private String published="";
    private volatile File latestSegment;
    TimeShiftRecorder(Context context,VivintClient.Stream stream,int minutes)throws IOException{this(context,stream,minutes,false);}
    TimeShiftRecorder(Context context,VivintClient.Stream stream,int minutes,boolean motion)throws IOException{this(context,stream,minutes,motion,false,true,1000);}
    TimeShiftRecorder(Context context,VivintClient.Stream stream,int minutes,boolean motion,boolean live,boolean record,int sampleInterval)throws IOException{
        liveMode=live;recordEnabled=record;
        int retention=minutes==10||minutes==15||minutes==30||minutes==60?minutes:5;
        maxSegments=motion?8:retention*20;retentionMs=motion?24000L:retention*60000L;
        maxBytes=(motion?32L:Math.max(128L,retention*25L))*1024L*1024L;
        File parent=new File(context.getCacheDir(),motion?"motion-buffer":"timeshift");
        if(!parent.isDirectory()&&!parent.mkdirs())throw new IOException("Private buffer unavailable");
        if(recordEnabled&&parent.getUsableSpace()<MIN_FREE+32L*1024*1024)throw new IOException("Not enough free storage");
        dir=new File(parent,UUID.randomUUID().toString());
        if(!dir.mkdir())throw new IOException("Private buffer unavailable");
        index=new File(dir,"buffer.m3u8");
        playbackIndex=new File(dir,"playback.m3u8");
        try{
            String root=dir.getAbsolutePath();
            if(!root.matches("[A-Za-z0-9_./-]+"))throw new IOException("Unsupported private buffer path");
            vlc=new LibVLC(context,new ArrayList<>(Arrays.asList("--quiet","--no-video-title-show","--network-caching="+(liveMode?350:1000))));
            player=new MediaPlayer(vlc);
            media=new Media(vlc,Uri.parse(stream.address));
            media.addOption(":rtsp-tcp");media.addOption(":rtsp-user="+stream.username);media.addOption(":rtsp-pwd="+stream.password);
            media.addOption(":no-audio");media.addOption(":sout-no-audio");
            String output="std{access=livehttp{seglen="+(motion?2:3)+",delsegs=true,numsegs="+maxSegments+",index="+index.getAbsolutePath()+",index-url=segment-########.ts},mux=ts{use-key-frames},dst="+root+"/segment-########.ts}";
            if(liveMode){
                liveFrames=new LiveFrameSource(sampleInterval);
                media.setHWDecoderEnabled(true,false);
                if(recordEnabled)media.addOption(":sout=#duplicate{dst=display,dst="+output+"}");
                final MediaPlayer p=player;final android.view.Surface surface=liveFrames.surface();
                mainCall(()->{p.getVLCVout().setVideoSurface(surface,null);p.getVLCVout().setWindowSize(LiveFrameSource.WIDTH,LiveFrameSource.HEIGHT);p.getVLCVout().attachViews();});
                liveAttached=true;
            }else media.addOption(":sout=#"+output);
            player.setEventListener(e->{if(e.type==MediaPlayer.Event.EncounteredError||e.type==MediaPlayer.Event.EndReached)failed=true;});
            player.setMedia(media);player.setVolume(0);player.play();
        }catch(IOException|RuntimeException|LinkageError e){close();throw e;}
    }
    private static void mainCall(Runnable action)throws IOException{
        if(android.os.Looper.myLooper()==android.os.Looper.getMainLooper()){action.run();return;}
        java.util.concurrent.FutureTask<Void> task=new java.util.concurrent.FutureTask<>(action,null);
        new android.os.Handler(android.os.Looper.getMainLooper()).post(task);
        try{task.get(4,java.util.concurrent.TimeUnit.SECONDS);}
        catch(Exception e){task.cancel(false);if(e instanceof InterruptedException)Thread.currentThread().interrupt();throw new IOException("Video surface operation failed",e);}
    }
    LiveFrameSource liveFrames(){return liveFrames;}
    boolean recordingEnabled(){return recordEnabled;}
    boolean liveHealthy(){
        if(closed||failed||liveFrames==null){healthNote="Live stream stopped";return false;}
        if(liveFrames.failed()){healthNote=liveFrames.failure();return false;}
        long last=liveFrames.lastFrameAt();
        if(SystemClock.elapsedRealtime()-(last==0?createdAt:last)>12000L){healthNote="No fresh live frames for 12 seconds";return false;}
        return true;
    }
    File playlist(){return playbackIndex;}
    File latestSegment(){return latestSegment;}
    static void clearMotionStale(File cache){deleteTree(new File(cache,"motion-buffer"));}
    boolean ready(){return !closed&&availableMs>=10000L;}
    long windowStart(){return windowStart;}
    long windowEnd(){return windowStart>0?windowStart+availableMs:0;}
    long availableMs(){return availableMs;}
    int completedSegments(){return completedSegments;}
    int segmentFileCount(){return fileSegments;}
    long bufferBytes(){return bytes;}
    String recordingStatus(){return recordingStatus;}
    long megabytes(){return (bytes+1048575L)/1048576L;}
    String failureReason(){return healthNote;}
    String report(){return "Recorder: "+(availableMs/1000L)+"s · Segments: "+manifestSegments+"/"+maxSegments+" · Files: "+fileSegments+" · Storage: "+megabytes()+" MB / "+(maxBytes/1048576L)+" MB · Elapsed: "+((SystemClock.elapsedRealtime()-createdAt)/1000L)+"s · "+healthNote;}
    synchronized boolean healthy(){
        if(closed||failed||!recordEnabled){healthNote="Recorder stopped";return false;}
        File[] files=dir.listFiles();if(files==null){healthNote="Buffer directory unavailable";return false;}
        long total=0;int count=0;
        for(File file:files){total+=file.length();if(file.getName().endsWith(".ts"))count++;}
        bytes=total;fileSegments=count;
        if(bytes>maxBytes+64L*1024*1024){healthNote="Local DVR storage safety limit reached";return false;}
        if(dir.getUsableSpace()<MIN_FREE){healthNote="Low free storage";return false;}
        recordingStatus=completedSegments>0?"Completed footage available":count>0?"Segment files present; waiting for completed manifest":"Waiting for first recorded segment";
        if(index.isFile()&&index.length()>0&&index.length()<=65536L){
            try{
                byte[] data=Files.readAllBytes(index.toPath());
                TimeShiftPlaylist view=TimeShiftPlaylist.parse(new String(data,StandardCharsets.UTF_8),maxSegments);
                view=view.retainSuffix(retentionMs,maxBytes-16L*1024*1024,name->{File f=new File(dir,name);return f.isFile()?f.length():0;});
                manifestSegments=view.segments.size();
                if(view.segments.isEmpty())recordingStatus="No usable completed entries in recorder manifest";
                if(!view.segments.isEmpty()&&view.lastSequence>=lastSequence){
                    boolean complete=true;
                    for(TimeShiftPlaylist.Segment segment:view.segments){
                        File file=new File(dir,segment.name);
                        if(!file.isFile()||file.length()==0){complete=false;break;}
                    }
                    long first=segmentTimes.getOrDefault(view.firstSequence,0L);
                    if(first<=0){
                        long end=new File(dir,view.segments.get(view.segments.size()-1).name).lastModified();
                        first=Math.max(1,(end>0?end:System.currentTimeMillis())-view.durationMs);
                        for(int i=0;i<view.segments.size();i++){
                            TimeShiftPlaylist.Segment seg=view.segments.get(i);Long known=segmentTimes.get(seg.sequence);
                            if(known!=null){first=known;for(int j=0;j<i;j++)first-=view.segments.get(j).durationMs;break;}
                        }
                    }
                    String manifest=view.manifest(first);
                    if(!complete)recordingStatus="Manifest references incomplete or missing footage";
                    if(complete&&!manifest.equals(published)){
                        File temp=new File(dir,"playback.tmp");
                        Files.write(temp.toPath(),manifest.getBytes(StandardCharsets.UTF_8));
                        try{Files.move(temp.toPath(),playbackIndex.toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);}
                        catch(AtomicMoveNotSupportedException e){Files.move(temp.toPath(),playbackIndex.toPath(),StandardCopyOption.REPLACE_EXISTING);}
                        published=manifest;availableMs=view.durationMs;completedSegments=view.segments.size();recordingStatus="Completed footage available";windowStart=first;latestSegment=new File(dir,view.segments.get(view.segments.size()-1).name);
                        long timestamp=first;for(TimeShiftPlaylist.Segment segment:view.segments){segmentTimes.put(segment.sequence,timestamp);timestamp+=segment.durationMs;}
                        final long firstSequence=view.firstSequence;
                        segmentTimes.keySet().removeIf(sequence->sequence<firstSequence);
                        for(File f:files){long seq=TimeShiftPlaylist.sequenceOf(f.getName());if(seq>=0&&seq<firstSequence&&System.currentTimeMillis()-f.lastModified()>15000L)f.delete();}
                        if(view.lastSequence>lastSequence){lastSequence=view.lastSequence;lastProgress=SystemClock.elapsedRealtime();healthNote="Recording";}
                    }
                }
            }catch(IOException|RuntimeException ignored){recordingStatus="Recorder manifest read/publish failed";}
        }
        if(SystemClock.elapsedRealtime()-lastProgress>=45000L){healthNote="No completed segment for 45 seconds";return false;}
        return true;
    }
    @Override public synchronized void close(){
        if(closed)return;closed=true;
        if(player!=null&&liveMode){final MediaPlayer p=player;try{mainCall(()->{if(p.getVLCVout().areViewsAttached())p.getVLCVout().detachViews();});}catch(IOException|RuntimeException ignored){}liveAttached=false;}
        if(player!=null){try{player.setEventListener(null);player.stop();}catch(RuntimeException ignored){}try{player.release();}catch(RuntimeException ignored){}player=null;}
        if(media!=null){try{media.release();}catch(RuntimeException ignored){}media=null;}
        if(vlc!=null){try{vlc.release();}catch(RuntimeException ignored){}vlc=null;}
        if(liveFrames!=null){liveFrames.close();liveFrames=null;}
        deleteTree(dir);
    }
    static void clearStale(File cache){deleteTree(new File(cache,"timeshift"));}
    private static void deleteTree(File root){
        if(root==null)return;
        File[] children=root.listFiles();if(children!=null)for(File child:children){if(child.isDirectory())deleteTree(child);else child.delete();}
        root.delete();
    }
}

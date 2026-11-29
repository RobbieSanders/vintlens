package com.gathin.cameratest;

import android.content.Context;
import android.os.SystemClock;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;

final class TimeShiftRecorder implements AutoCloseable {
    static final long MIN_FREE=256L*1024*1024;
    private final File dir,index,playbackIndex;
    private final int maxSegments;
    private final long maxBytes;
    private volatile boolean closed;
    private long lastProgress=SystemClock.elapsedRealtime(),lastSequence=-1;
    private volatile long availableMs,bytes,windowStart;
    private final Map<Long,Long> segmentTimes=new HashMap<>();
    private String published="";
    TimeShiftRecorder(Context context,int minutes)throws IOException{
        int retention=minutes==10||minutes==15||minutes==30||minutes==60?minutes:5;
        maxSegments=retention*12;
        maxBytes=Math.max(128L,retention*25L)*1024L*1024L;
        File parent=new File(context.getCacheDir(),"timeshift");
        if(!parent.isDirectory()&&!parent.mkdirs())throw new IOException("Private buffer unavailable");
        if(parent.getUsableSpace()<MIN_FREE+32L*1024*1024)throw new IOException("Not enough free storage");
        dir=new File(parent,UUID.randomUUID().toString());
        if(!dir.mkdir())throw new IOException("Private buffer unavailable");
        index=new File(dir,"buffer.m3u8");
        playbackIndex=new File(dir,"playback.m3u8");
        if(!dir.getAbsolutePath().matches("[A-Za-z0-9_./-]+")){close();throw new IOException("Unsupported private buffer path");}
    }
    static String outputOption(String root,int segments){
        if(root==null||!root.matches("[A-Za-z0-9_./-]+")||segments<1||segments>720)throw new IllegalArgumentException("Invalid buffer output");
        return ":sout=#duplicate{dst=display,dst=std{access=livehttp{seglen=5,delsegs=true,numsegs="+segments+",index="+root+"/buffer.m3u8,index-url=segment-########.ts},mux=ts{use-key-frames},dst="+root+"/segment-########.ts},select=video}";
    }
    String outputOption(){return outputOption(dir.getAbsolutePath(),maxSegments);}
    File playlist(){return playbackIndex;}
    boolean ready(){return availableMs>=10000L&&playbackIndex.isFile();}
    long windowStart(){return windowStart;}
    long windowEnd(){return windowStart>0?windowStart+availableMs:0;}
    long availableMs(){return availableMs;}
    long megabytes(){return (bytes+1048575L)/1048576L;}
    synchronized boolean healthy(){
        if(closed)return false;
        File[] files=dir.listFiles();if(files==null)return false;
        bytes=0;
        for(File file:files){bytes+=file.length();if(bytes>maxBytes)return false;}
        if(dir.getUsableSpace()<MIN_FREE)return false;
        if(index.isFile()&&index.length()>0&&index.length()<=65536L){
            try{
                byte[] data=Files.readAllBytes(index.toPath());
                TimeShiftPlaylist view=TimeShiftPlaylist.parse(new String(data,StandardCharsets.UTF_8),maxSegments);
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
                    if(complete&&!manifest.equals(published)){
                        File temp=new File(dir,"playback.tmp");
                        Files.write(temp.toPath(),manifest.getBytes(StandardCharsets.UTF_8));
                        try{Files.move(temp.toPath(),playbackIndex.toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);}
                        catch(AtomicMoveNotSupportedException e){Files.move(temp.toPath(),playbackIndex.toPath(),StandardCopyOption.REPLACE_EXISTING);}
                        published=manifest;availableMs=view.durationMs;windowStart=first;
                        long timestamp=first;for(TimeShiftPlaylist.Segment segment:view.segments){segmentTimes.put(segment.sequence,timestamp);timestamp+=segment.durationMs;}
                        segmentTimes.keySet().removeIf(sequence->sequence<view.firstSequence);
                        if(view.lastSequence>lastSequence){lastSequence=view.lastSequence;lastProgress=SystemClock.elapsedRealtime();}
                    }
                }
            }catch(IOException|RuntimeException ignored){}
        }
        return SystemClock.elapsedRealtime()-lastProgress<45000L;
    }
    @Override public synchronized void close(){
        if(closed)return;closed=true;deleteTree(dir);
    }
    static void clearStale(File cache){deleteTree(new File(cache,"timeshift"));}
    private static void deleteTree(File root){
        if(root==null)return;
        File[] children=root.listFiles();if(children!=null)for(File child:children){if(child.isDirectory())deleteTree(child);else child.delete();}
        root.delete();
    }
}

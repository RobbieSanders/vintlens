package com.gathin.cameratest;

import android.content.Context;
import android.net.Uri;
import android.os.SystemClock;
import org.videolan.libvlc.LibVLC;
import org.videolan.libvlc.Media;
import org.videolan.libvlc.MediaPlayer;
import java.io.*;
import java.util.*;

final class TimeShiftRecorder implements AutoCloseable {
    static final long MAX_BYTES=128L*1024*1024, MIN_FREE=256L*1024*1024;
    private final File dir,index;
    private LibVLC vlc;
    private MediaPlayer player;
    private Media media;
    private volatile boolean failed,closed;
    private long began=SystemClock.elapsedRealtime(),lastProgress=began,observedIndex,lastCompleted;
    private long bytes;
    TimeShiftRecorder(Context context,VivintClient.Stream stream)throws IOException{
        File parent=new File(context.getCacheDir(),"timeshift");
        if(!parent.isDirectory()&&!parent.mkdirs())throw new IOException("Private buffer unavailable");
        if(parent.getUsableSpace()<MIN_FREE+MAX_BYTES)throw new IOException("Not enough free storage");
        dir=new File(parent,UUID.randomUUID().toString());
        if(!dir.mkdir())throw new IOException("Private buffer unavailable");
        index=new File(dir,"buffer.m3u8");
        try{
            // Local file output only: no listening socket, upload, or re-encoding.
            String root=dir.getAbsolutePath();
            if(!root.matches("[A-Za-z0-9_./-]+"))throw new IOException("Unsupported private buffer path");
            vlc=new LibVLC(context,new ArrayList<>(Arrays.asList("--quiet","--no-video-title-show","--network-caching=1000")));
            player=new MediaPlayer(vlc);
            media=new Media(vlc,Uri.parse(stream.address));
            media.addOption(":rtsp-tcp");media.addOption(":rtsp-user="+stream.username);media.addOption(":rtsp-pwd="+stream.password);
            media.addOption(":no-audio");media.addOption(":sout-no-audio");
            media.addOption(":sout=#std{access=livehttp{seglen=10,delsegs=true,numsegs=30,index="+index.getAbsolutePath()+",index-url=segment-########.ts},mux=ts{use-key-frames},dst="+root+"/segment-########.ts}");
            player.setEventListener(e->{if(e.type==MediaPlayer.Event.EncounteredError||e.type==MediaPlayer.Event.EndReached)failed=true;});
            player.setMedia(media);player.setVolume(0);player.play();
        }catch(IOException|RuntimeException|LinkageError e){close();throw e;}
    }
    File playlist(){return index;}
    boolean ready(){return index.isFile()&&index.length()>0&&lastCompleted>0;}
    long lastCompletedAt(){return lastCompleted;}
    long megabytes(){return (bytes+1048575L)/1048576L;}
    void fail(){failed=true;}
    boolean healthy(){
        if(closed||failed)return false;
        File[] files=dir.listFiles();if(files==null)return false;
        bytes=0;
        for(File file:files){bytes+=file.length();if(bytes>MAX_BYTES)return false;}
        if(dir.getUsableSpace()<MIN_FREE)return false;
        long modified=index.lastModified();
        if(modified>0&&modified!=observedIndex&&index.length()>0){
            observedIndex=modified;lastProgress=SystemClock.elapsedRealtime();lastCompleted=modified;
        }
        return SystemClock.elapsedRealtime()-lastProgress<45000L;
    }
    @Override public void close(){
        if(closed)return;closed=true;
        if(player!=null){try{player.setEventListener(null);player.stop();}catch(RuntimeException ignored){}try{player.release();}catch(RuntimeException ignored){}player=null;}
        if(media!=null){try{media.release();}catch(RuntimeException ignored){}media=null;}
        if(vlc!=null){try{vlc.release();}catch(RuntimeException ignored){}vlc=null;}
        deleteTree(dir);
    }
    static void clearStale(File cache){deleteTree(new File(cache,"timeshift"));}
    private static void deleteTree(File root){
        if(root==null)return;
        File[] children=root.listFiles();if(children!=null)for(File child:children){if(child.isDirectory())deleteTree(child);else child.delete();}
        root.delete();
    }
}

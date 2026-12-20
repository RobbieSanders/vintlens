package com.gathin.cameratest;

import android.content.Context;
import java.io.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

final class LocalEventPreview implements AutoCloseable {
    private static final long MAX_CLIP=12L*1024*1024;
    final String key,session,status;
    final int[] pixels;
    final float[] topBox;
    final long clipDurationMs,clipBytes;
    final int clipSegments;
    File clip;
    private LocalEventPreview(String key,String session,int[] pixels,File clip,String status){this(key,session,pixels,clip,status,0,0,0,null);}
    private LocalEventPreview(String key,String session,int[] pixels,File clip,String status,long duration,long bytes,int segments,float[] topBox){this.key=key;this.session=session;this.pixels=pixels.clone();this.clip=clip;this.status=status;clipDurationMs=duration;clipBytes=bytes;clipSegments=segments;this.topBox=topBox==null?null:topBox.clone();}
    static LocalEventPreview snapshot(String key,String session,int[] pixels,String status){return new LocalEventPreview(key,session,pixels,null,status);}
    static LocalEventPreview snapshot(String key,String session,int[] pixels,String status,float[] topBox){return new LocalEventPreview(key,session,pixels,null,status,0,0,0,topBox);}
    static LocalEventPreview capture(Context context,String key,String session,int[] pixels,File segment,File playlist,boolean video){
        return capture(context,key,session,pixels,segment,playlist,video,250L,null);
    }
    static LocalEventPreview capture(Context context,String key,String session,int[] pixels,File segment,File playlist,boolean video,long budgetMs){
        return capture(context,key,session,pixels,segment,playlist,video,budgetMs,null);
    }
    static LocalEventPreview capture(Context context,String key,String session,int[] pixels,File segment,File playlist,boolean video,long budgetMs,float[] topBox){
        if(!video)return new LocalEventPreview(key,session,pixels,null,"Detection snapshot",0,0,0,topBox);
        if(segment==null||!segment.isFile()||segment.length()==0)return new LocalEventPreview(key,session,pixels,null,"Recording unavailable · Snapshot shown",0,0,0,topBox);
        long deadline=android.os.SystemClock.elapsedRealtime()+Math.max(250L,Math.min(1500L,budgetMs));
        File folder=null;File copy=null;String status="Recording unavailable · Snapshot shown";
        try{
            File parent=new File(context.getCacheDir(),"popup-clips");
            if((!parent.isDirectory()&&!parent.mkdirs())||parent.getUsableSpace()<=TimeShiftRecorder.MIN_FREE+MAX_CLIP)throw new IOException("Insufficient preview storage");
            folder=new File(parent,"local-"+UUID.randomUUID());if(!folder.mkdir())throw new IOException("Private clip folder unavailable");
            List<TimeShiftPlaylist.Segment> selected=new ArrayList<>();
            if(playlist!=null&&playlist.isFile()&&playlist.length()<=65536){
                TimeShiftPlaylist p=TimeShiftPlaylist.parse(new String(Files.readAllBytes(playlist.toPath()),StandardCharsets.UTF_8),8);
                long length=0,duration=0;int end=-1;
                for(int i=0;i<p.segments.size();i++)if(p.segments.get(i).name.equals(segment.getName()))end=i;
                for(int i=end;i>=0;i--){
                    TimeShiftPlaylist.Segment s=p.segments.get(i);File src=new File(playlist.getParentFile(),s.name);
                    long n=src.length();if(!src.isFile()||n<=0||n>MAX_CLIP-length||(!selected.isEmpty()&&duration+s.durationMs>10000))break;
                    selected.add(0,s);length+=n;duration+=s.durationMs;if(duration>=5000)break;
                }
            }
            if(selected.isEmpty())throw new IOException("Completed playlist segment unavailable or too large");
            long total=0,target=1,duration=0;
            StringBuilder media=new StringBuilder();
            for(TimeShiftPlaylist.Segment s:selected){
                if(android.os.SystemClock.elapsedRealtime()>=deadline)throw new IOException("Preview preparation budget reached");
                File src=new File(playlist.getParentFile(),s.name),dst=new File(folder,s.name);
                long size=src.length();if(size<=0||size>MAX_CLIP-total)throw new IOException("Recording exceeds preview limit");
                try{Files.createLink(dst.toPath(),src.toPath());}
                catch(IOException|UnsupportedOperationException|SecurityException e){
                    try(InputStream in=new FileInputStream(src);OutputStream out=new FileOutputStream(dst)){
                        byte[] bytes=new byte[65536];int n;long copied=0;
                        while((n=in.read(bytes))!=-1){if(android.os.SystemClock.elapsedRealtime()>=deadline)throw new IOException("Preview preparation budget reached");copied+=n;if(copied>MAX_CLIP-total)throw new IOException("Recording exceeds preview limit");out.write(bytes,0,n);}
                    }
                }
                if(dst.length()!=size)throw new IOException("Incomplete recording");
                total+=size;duration+=s.durationMs;target=Math.max(target,(s.durationMs+999)/1000);
                media.append(String.format(Locale.US,"#EXTINF:%.3f,\n%s\n",s.durationMs/1000d,s.name));
            }
            copy=new File(folder,"event.m3u8");
            String manifest="#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:"+target+"\n#EXT-X-MEDIA-SEQUENCE:"+selected.get(0).sequence+"\n#EXT-X-PLAYLIST-TYPE:VOD\n"+media+"#EXT-X-ENDLIST\n";
            Files.write(copy.toPath(),manifest.getBytes(StandardCharsets.UTF_8));status="Recorded event · "+Math.round(duration/1000f)+"s";
            return new LocalEventPreview(key,session,pixels,copy,status,duration,total,selected.size(),topBox);
        }catch(IOException|RuntimeException e){
            if(folder!=null)deleteOwned(folder);copy=null;String why=e.getMessage();
            status="Recording unavailable · "+("Preview preparation budget reached".equals(why)?"Preparation timed out":why!=null&&why.startsWith("Completed playlist")?"No usable segment":why!=null&&why.startsWith("Insufficient preview storage")?"Low storage":why!=null&&why.startsWith("Recording exceeds")?"Clip exceeds storage limit":"Incomplete recording or copy failed")+" · Snapshot shown";
        }
        return new LocalEventPreview(key,session,pixels,copy,status,0,0,0,topBox);
    }
    File detachClip(){File file=clip;clip=null;return file;}
    static void deleteClip(File f){if(f==null)return;File parent=f.getParentFile();if(parent!=null&&parent.getName().startsWith("local-")&&"event.m3u8".equals(f.getName()))deleteOwned(parent);else f.delete();}
    static void deleteOwned(File f){if(f==null)return;if(f.isDirectory()){File[] children=f.listFiles();if(children!=null)for(File child:children)deleteOwned(child);}f.delete();}
    @Override public void close(){if(clip!=null){deleteClip(clip);clip=null;}}
}

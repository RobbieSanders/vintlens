package com.gathin.cameratest;

import android.content.Context;
import java.io.*;

final class LocalEventPreview implements AutoCloseable {
    private static final long MAX_CLIP=4L*1024*1024;
    final String key,session;
    final int[] pixels;
    File clip;
    private LocalEventPreview(String key,String session,int[] pixels,File clip){this.key=key;this.session=session;this.pixels=pixels.clone();this.clip=clip;}
    static LocalEventPreview capture(Context context,String key,String session,int[] pixels,File segment,boolean video){
        File copy=null;
        if(video&&segment!=null&&segment.isFile()&&segment.length()>0&&segment.length()<=MAX_CLIP){
            try{
                File parent=new File(context.getCacheDir(),"popup-clips");
                if((parent.isDirectory()||parent.mkdirs())&&parent.getUsableSpace()>TimeShiftRecorder.MIN_FREE+MAX_CLIP){
                    copy=File.createTempFile("local-event-",".ts",parent);
                    try(InputStream in=new FileInputStream(segment);OutputStream out=new FileOutputStream(copy)){
                        byte[] bytes=new byte[32768];int n;long total=0;
                        while((n=in.read(bytes))!=-1){total+=n;if(total>MAX_CLIP)throw new IOException("Clip exceeds limit");out.write(bytes,0,n);}
                        if(total==0)throw new IOException("Empty clip");
                    }
                }
            }catch(IOException|RuntimeException e){if(copy!=null)copy.delete();copy=null;}
        }
        return new LocalEventPreview(key,session,pixels,copy);
    }
    File detachClip(){File file=clip;clip=null;return file;}
    @Override public void close(){if(clip!=null){clip.delete();clip=null;}}
}

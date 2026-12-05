package com.gathin.cameratest;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.media.*;
import android.os.Build;
import android.os.SystemClock;
import java.io.File;
import java.nio.ByteBuffer;
import java.util.*;

final class LocalMotionMonitor implements AutoCloseable {
    private final Context context;
    private final SessionVault vault;
    private final AlertPreferences options;
    private final SharedPreferences diagnostics;
    private final LocalMotionDetector detector=new LocalMotionDetector();
    private TimeShiftRecorder recorder;
    private VivintClient.Camera camera;
    private String session="",lastSegment="",lastReport="";
    private long retryAt,lastAlert;
    private static volatile Sample preview;
    private static final class Sample{
        final String session;final byte[] data;final long at;
        Sample(String session,byte[] data){this.session=session;this.data=data.clone();at=SystemClock.elapsedRealtime();}
    }
    static byte[] testSample(String session){Sample p=preview;return p!=null&&p.session.equals(session)&&SystemClock.elapsedRealtime()-p.at<15000&&MainActivity.motionTestActive()?p.data.clone():null;}
    static void clearTestSample(){preview=null;}
    LocalMotionMonitor(Context context,SessionVault vault,AlertPreferences options){
        this.context=context.getApplicationContext();this.vault=vault;this.options=options;
        diagnostics=context.getSharedPreferences("alert_diagnostics",Context.MODE_PRIVATE);
        TimeShiftRecorder.clearMotionStale(context.getCacheDir());
    }
    private void report(String value){if(value.equals(lastReport))return;lastReport=value;diagnostics.edit().putString("localMotion",value).apply();}
    private void decision(String value){diagnostics.edit().putString("motionDecision",value).apply();}
    private void error(String value){diagnostics.edit().putString("motionLastError",value).apply();}
    private boolean current(String marker,String key){return !marker.isEmpty()&&marker.equals(vault.sessionMarker())&&key.equals(options.localMotionCamera(marker))&&MainActivity.motionForegroundAllowed();}
    VivintClient.Alert tick(String blocked,boolean test,Map<String,String> arms,long armsAt){
        long now=SystemClock.elapsedRealtime();
        String marker=vault.sessionMarker(),key=options.localMotionCamera(marker);
        if(!test)clearTestSample();
        if(key.isEmpty()){pause("Off · No camera selected");return null;}
        if(!blocked.isEmpty()){pause("Paused · "+blocked);return null;}
        String arm=arms.get(key);
        boolean eligibleArm=arm!=null&&now-armsAt<=Math.max(120000L,options.pollSeconds()*3000L)&&SecurityPolicy.permitted("Motion detected",arm,options.get("stay",true),options.get("away",true),options.get("disarmed",false),false,false,true,false);
        String suppression=options.get("dnd",false)?"Do not disturb enabled":options.quietNow()?"Quiet hours":!eligibleArm?(arm==null?"Alarm mode not yet available":"Notifications disabled or stale for "+arm):"";
        if(!test&&!suppression.isEmpty()){pause("Paused · "+suppression);return null;}
        if(camera!=null&&(!key.equals(camera.key)||!marker.equals(session)))pause("Camera selection changed");
        if(recorder==null){
            if(now<retryAt){report("Retrying camera in "+((retryAt-now+999)/1000)+"s");return null;}
            try{
                for(VivintClient.Camera candidate:vault.cameraInventory(false))if(candidate.key.equals(key)){camera=candidate;break;}
                if(camera==null||!current(marker,key)){pause("Selected camera unavailable or session changed");retryAt=now+15000L;return null;}
                if(!test&&!options.cameraEnabled(AlertExtras.panel(key),camera.name)){pause("Camera notifications disabled");return null;}
                VivintClient.Stream stream=null;
                for(VivintClient.Stream source:camera.streams)if(source.label.startsWith("SD")&&!source.label.contains("without Opus")){stream=source;break;}
                if(stream==null)for(VivintClient.Stream source:camera.streams)if(source.label.startsWith("SD")){stream=source;break;}
                if(stream==null){pause("No SD stream for selected camera");retryAt=now+30000L;return null;}
                session=marker;recorder=new TimeShiftRecorder(context,stream,5,true);report("Connecting to "+camera.name+" · Waiting for first segment");
            }catch(Exception|LinkageError e){error("Camera startup failed ("+e.getClass().getSimpleName()+")");pause("Unable to start selected camera");retryAt=now+15000L;}
            return null;
        }
        if(!test&&!options.cameraEnabled(AlertExtras.panel(key),camera.name)){pause("Camera notifications disabled");return null;}
        if(!recorder.healthy()){String reason=recorder.failureReason();error(reason);pause(reason);retryAt=now+15000L;return null;}
        File latest=recorder.latestSegment();
        if(latest==null){report("Waiting for first complete segment · "+recorder.report());return null;}
        if(latest.getName().equals(lastSegment))return null;
        lastSegment=latest.getName();
        List<byte[]> frames=sample(latest);
        if(frames.isEmpty()){
            diagnostics.edit().putLong("motionDecodeFailures",diagnostics.getLong("motionDecodeFailures",0)+1).apply();
            error("Both Android video decoding methods returned no frame");report("Segment received · Frame decoding failed");return null;
        }
        if(!current(marker,key)){pause("Session or camera changed during decoding");return null;}
        int threshold="High".equals(options.prefs.getString("localMotionSensitivity","Normal"))?4:"Low".equals(options.prefs.getString("localMotionSensitivity","Normal"))?15:8;
        boolean motion=false;int peak=0;
        for(byte[] frame:frames){motion|=detector.update(frame,threshold);peak=Math.max(peak,detector.score());}
        long wall=System.currentTimeMillis();
        SharedPreferences.Editor info=diagnostics.edit().putLong("motionFrames",diagnostics.getLong("motionFrames",0)+frames.size()).putLong("motionLastFrame",wall).putInt("motionScore",peak).putInt("motionThreshold",threshold);
        if(motion)info.putLong("motionLastMovement",wall).putLong("motionDetections",diagnostics.getLong("motionDetections",0)+1);
        info.apply();
        if(test&&MainActivity.motionTestActive())preview=new Sample(marker,frames.get(frames.size()-1));
        report("Monitoring "+camera.name+" · "+frames.size()+" frame(s) per latest segment");
        if(test){if(motion)decision("Test movement detected"+(suppression.isEmpty()?" · Test mode, no popup":" · Normal alerts blocked: "+suppression));return null;}
        if(!motion)return null;
        if(lastAlert!=0&&now-lastAlert<60000L){decision("Movement detected · 60-second cooldown");return null;}
        VivintClient.Alert event=new VivintClient.Alert(key+":local-motion:"+wall,camera.name,"Motion detected",arm,wall);
        if(!options.localMotionMatches(event,marker)){decision("Movement detected · Notification preferences blocked alert");return null;}
        lastAlert=now;decision("Movement detected · Submitting local notification");return event;
    }
    private List<byte[]> sample(File file){
        List<byte[]> frames=decodeSegment(file);
        if(!frames.isEmpty())return frames;
        MediaMetadataRetriever r=new MediaMetadataRetriever();
        try{
            r.setDataSource(file.getAbsolutePath());
            for(long at:new long[]{0,1000000,2000000}){
                Bitmap bitmap=null,scaled=null;
                try{
                    bitmap=Build.VERSION.SDK_INT>=27?r.getScaledFrameAtTime(at,MediaMetadataRetriever.OPTION_CLOSEST,64,36):r.getFrameAtTime(at,MediaMetadataRetriever.OPTION_CLOSEST);
                    if(bitmap==null)continue;
                    scaled=Bitmap.createScaledBitmap(bitmap,64,36,true);
                    int[] pixels=new int[64*36];scaled.getPixels(pixels,0,64,0,0,64,36);
                    byte[] y=new byte[pixels.length];
                    for(int i=0;i<pixels.length;i++){int p=pixels[i];y[i]=(byte)((77*((p>>16)&255)+150*((p>>8)&255)+29*(p&255))>>8);}
                    frames.add(y);
                }finally{if(scaled!=null&&scaled!=bitmap)scaled.recycle();if(bitmap!=null)bitmap.recycle();}
            }
        }catch(Exception|LinkageError ignored){}finally{try{r.release();}catch(Exception ignored){}}
        return frames;
    }
    private List<byte[]> decodeSegment(File file){
        ArrayList<byte[]> frames=new ArrayList<>();
        MediaExtractor extractor=new MediaExtractor();MediaCodec codec=null;
        try{
            extractor.setDataSource(file.getAbsolutePath());
            MediaFormat format=null;
            for(int i=0;i<extractor.getTrackCount();i++){
                MediaFormat f=extractor.getTrackFormat(i);String mime=f.getString(MediaFormat.KEY_MIME);
                if(mime!=null&&mime.startsWith("video/")){extractor.selectTrack(i);format=f;break;}
            }
            if(format==null)return frames;
            String mime=format.getString(MediaFormat.KEY_MIME);
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT,MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            codec=MediaCodec.createDecoderByType(mime);codec.configure(format,null,null,0);codec.start();
            MediaCodec.BufferInfo out=new MediaCodec.BufferInfo();
            boolean inputDone=false,outputDone=false;long deadline=SystemClock.elapsedRealtime()+2200L,last=Long.MIN_VALUE;
            while(!outputDone&&frames.size()<5&&SystemClock.elapsedRealtime()<deadline&&!Thread.currentThread().isInterrupted()){
                if(!inputDone){
                    int index=codec.dequeueInputBuffer(5000);
                    if(index>=0){ByteBuffer input=codec.getInputBuffer(index);if(input==null)break;input.clear();int size=extractor.readSampleData(input,0);
                        if(size<0){codec.queueInputBuffer(index,0,0,0,MediaCodec.BUFFER_FLAG_END_OF_STREAM);inputDone=true;}
                        else{codec.queueInputBuffer(index,0,size,extractor.getSampleTime(),0);extractor.advance();}}
                }
                int index=codec.dequeueOutputBuffer(out,5000);
                if(index>=0){
                    try{
                        if(out.size>0&&(last==Long.MIN_VALUE||out.presentationTimeUs-last>=500000L)){
                            android.media.Image image=codec.getOutputImage(index);
                            if(image!=null)try{
                                android.media.Image.Plane plane=image.getPlanes()[0];ByteBuffer buffer=plane.getBuffer();android.graphics.Rect crop=image.getCropRect();
                                byte[] luminance=new byte[64*36];int base=buffer.position();
                                for(int y=0;y<36;y++)for(int x=0;x<64;x++){
                                    int offset=base+(crop.top+y*crop.height()/36)*plane.getRowStride()+(crop.left+x*crop.width()/64)*plane.getPixelStride();
                                    if(offset<base||offset>=buffer.limit())throw new IllegalStateException("Invalid decoder plane");
                                    luminance[y*64+x]=buffer.get(offset);
                                }
                                frames.add(luminance);last=out.presentationTimeUs;
                            }finally{image.close();}
                        }
                        outputDone=(out.flags&MediaCodec.BUFFER_FLAG_END_OF_STREAM)!=0;
                    }finally{codec.releaseOutputBuffer(index,false);}
                }
            }
        }catch(Exception|LinkageError ignored){}finally{
            if(codec!=null){try{codec.stop();}catch(Exception ignored){}try{codec.release();}catch(Exception ignored){}}
            try{extractor.release();}catch(Exception ignored){}
        }
        return frames;
    }
    void pause(String reason){
        if(recorder!=null){recorder.close();recorder=null;}
        camera=null;session="";lastSegment="";detector.reset();clearTestSample();report(reason);
    }
    @Override public void close(){pause("Stopped");}
}

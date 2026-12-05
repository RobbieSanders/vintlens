package com.gathin.cameratest;
import android.content.Context;
import android.graphics.Bitmap;
import android.media.MediaMetadataRetriever;
import android.os.Build;
import android.os.SystemClock;
import java.io.File;
import java.util.Map;

final class LocalMotionMonitor implements AutoCloseable {
    private final Context context;
    private final SessionVault vault;
    private final AlertPreferences options;
    private final LocalMotionDetector detector=new LocalMotionDetector();
    private TimeShiftRecorder recorder;
    private VivintClient.Camera camera;
    private String session="",lastSegment="",lastReport="";
    private long retryAt,lastAlert;
    LocalMotionMonitor(Context context,SessionVault vault,AlertPreferences options){
        this.context=context.getApplicationContext();this.vault=vault;this.options=options;
        TimeShiftRecorder.clearMotionStale(context.getCacheDir());
    }
    private void report(String value){if(value.equals(lastReport))return;lastReport=value;context.getSharedPreferences("alert_diagnostics",Context.MODE_PRIVATE).edit().putString("localMotion",value).apply();}
    private boolean current(String marker,String key){return !marker.isEmpty()&&marker.equals(vault.sessionMarker())&&key.equals(options.localMotionCamera(marker));}
    VivintClient.Alert tick(boolean allowed,Map<String,String> arms,long armsAt){
        long now=SystemClock.elapsedRealtime();
        String marker=vault.sessionMarker(),key=options.localMotionCamera(marker);
        if(!allowed||key.isEmpty()||!vault.usable()||options.get("dnd",false)||options.quietNow()){
            pause(key.isEmpty()?"Off":"Paused · TV, privacy, quiet hours or playback");return null;
        }
        String arm=arms.get(key);
        if(arm==null||now-armsAt>Math.max(120000L,options.pollSeconds()*3000L)||!SecurityPolicy.permitted("Motion detected",arm,options.get("stay",true),options.get("away",true),options.get("disarmed",false),false,false,true,false)){
            pause("Waiting for eligible alarm mode");return null;
        }
        if(camera!=null&&(!key.equals(camera.key)||!marker.equals(session)))pause("Camera selection changed");
        if(recorder==null){
            if(now<retryAt)return null;
            try{
                for(VivintClient.Camera candidate:vault.cameraInventory(false))if(candidate.key.equals(key)){camera=candidate;break;}
                if(camera==null||!current(marker,key)||MainActivity.visible||!options.cameraEnabled(AlertExtras.panel(key),camera.name)){pause("Selected camera unavailable or disabled");retryAt=now+30000L;return null;}
                VivintClient.Stream stream=null;
                for(VivintClient.Stream source:camera.streams)if(source.label.startsWith("SD")&&!source.label.contains("without Opus")){stream=source;break;}
                if(stream==null)for(VivintClient.Stream source:camera.streams)if(source.label.startsWith("SD")){stream=source;break;}
                if(stream==null){pause("No SD stream for selected camera");retryAt=now+60000L;return null;}
                session=marker;recorder=new TimeShiftRecorder(context,stream,5,true);report("Starting local frame analysis");
            }catch(Exception|LinkageError error){pause("Unable to start selected camera");retryAt=now+30000L;}
            return null;
        }
        if(!options.cameraEnabled(AlertExtras.panel(key),camera.name)){pause("Camera notifications disabled");return null;}
        if(!recorder.healthy()){String reason=recorder.failureReason();pause(reason);retryAt=now+30000L;return null;}
        File latest=recorder.latestSegment();
        if(latest==null||latest.getName().equals(lastSegment))return null;
        lastSegment=latest.getName();
        byte[] frame=sample(latest);
        if(frame==null){report("Cannot decode current segment · Waiting for next");return null;}
        int threshold="High".equals(options.prefs.getString("localMotionSensitivity","Normal"))?8:"Low".equals(options.prefs.getString("localMotionSensitivity","Normal"))?22:14;
        boolean motion=detector.update(frame,threshold);
        report("Monitoring "+camera.name+" · Frame sampled");
        if(!motion||(lastAlert!=0&&now-lastAlert<60000L)||!current(marker,key)||MainActivity.visible)return null;
        long wall=System.currentTimeMillis();lastAlert=now;
        VivintClient.Alert event=new VivintClient.Alert(key+":local-motion:"+wall,camera.name,"Motion detected",arm,wall);
        return options.localMotionMatches(event,marker)?event:null;
    }
    private byte[] sample(File file){
        MediaMetadataRetriever retriever=new MediaMetadataRetriever();Bitmap bitmap=null,scaled=null;
        try{
            retriever.setDataSource(file.getAbsolutePath());
            bitmap=Build.VERSION.SDK_INT>=27?retriever.getScaledFrameAtTime(-1,MediaMetadataRetriever.OPTION_CLOSEST_SYNC,64,36):retriever.getFrameAtTime(-1,MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
            if(bitmap==null)return null;
            scaled=Bitmap.createScaledBitmap(bitmap,64,36,true);
            int[] pixels=new int[64*36];scaled.getPixels(pixels,0,64,0,0,64,36);
            byte[] luminance=new byte[pixels.length];
            for(int i=0;i<pixels.length;i++){int p=pixels[i];luminance[i]=(byte)((77*((p>>16)&255)+150*((p>>8)&255)+29*(p&255))>>8);}
            return luminance;
        }catch(Exception|LinkageError e){return null;}
        finally{if(scaled!=null&&scaled!=bitmap)scaled.recycle();if(bitmap!=null)bitmap.recycle();try{retriever.release();}catch(Exception ignored){}}
    }
    void pause(String reason){
        if(recorder!=null){recorder.close();recorder=null;}
        camera=null;session="";lastSegment="";detector.reset();report(reason);
    }
    @Override public void close(){pause("Stopped");}
}

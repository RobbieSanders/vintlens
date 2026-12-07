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
    static final int WIDTH=320,HEIGHT=180;
    private final LocalMotionDetector detector=new LocalMotionDetector();
    private final PersonPresence presence=new PersonPresence();
    private final PersonValidation.Tracker tracking=new PersonValidation.Tracker();
    private String previousAiConfig="";
    private boolean hdFallback;
    private PersonDetector ai;
    private int[] previousFrame;
    private String previousMode="",presenceKey="";
    private boolean previousTest;
    private long lastInferenceAt;
    private TimeShiftRecorder recorder;
    private VivintClient.Camera camera;
    private String session="",lastSegment="",lastReport="";
    private long retryAt,lastAlert;
    private static volatile Sample preview;
    private LocalEventPreview eventPreview;
    LocalEventPreview takeEventPreview(){LocalEventPreview p=eventPreview;eventPreview=null;return p;}
    private void clearEventPreview(){if(eventPreview!=null){eventPreview.close();eventPreview=null;}}
    private static final class Sample{
        final String session;final int[] data;final long at;
        Sample(String session,int[] data){this.session=session;this.data=data.clone();at=SystemClock.elapsedRealtime();}
    }
    static int[] testSample(String session){Sample p=preview;return p!=null&&p.session.equals(session)&&SystemClock.elapsedRealtime()-p.at<15000&&MainActivity.motionTestActive()?p.data.clone():null;}
    static void clearTestSample(){preview=null;}
    LocalMotionMonitor(Context context,SessionVault vault,AlertPreferences options){
        this.context=context.getApplicationContext();this.vault=vault;this.options=options;
        diagnostics=context.getSharedPreferences("alert_diagnostics",Context.MODE_PRIVATE);
        TimeShiftRecorder.clearMotionStale(context.getCacheDir());
    }
    private void report(String value){if(value.equals(lastReport)&&MainActivity.visible)return;lastReport=value;SharedPreferences.Editor e=diagnostics.edit().putString("localMotion",value);if(!MainActivity.visible)e.putString("motionBackground53",value);e.apply();}
    private void decision(String value){String prefix="AI person".equals(options.localDetectionMode())?"ai51":"basic51";SharedPreferences.Editor e=diagnostics.edit().putString("motionDecision",value).putString(prefix+"Decision",value);if(!MainActivity.visible)e.putString("motionBackgroundDecision53",value);e.apply();}
    private void error(String value){diagnostics.edit().putString("motionLastError",value).putString("motionActiveError53",value).apply();}
    private boolean current(String marker,String key){return !marker.isEmpty()&&marker.equals(vault.sessionMarker())&&key.equals(options.localMotionCamera(marker))&&MainActivity.motionForegroundAllowed();}
    VivintClient.Alert tick(String blocked,boolean test,Map<String,String> arms,long armsAt){
        clearEventPreview();long now=SystemClock.elapsedRealtime();
        String marker=vault.sessionMarker(),key=options.localMotionCamera(marker);
        if(!test)clearTestSample();
        if(key.isEmpty()){pause("Off · No camera selected");return null;}
        if(!blocked.isEmpty()){pause("Paused · "+blocked);return null;}
        String mode=options.localDetectionMode();boolean personMode="AI person".equals(mode);
        String identity=marker+":"+key;
        String quality=personMode&&"HD".equals(options.prefs.getString("aiQuality52","SD"))?"HD":"SD";
        boolean night=options.get("aiNight53",false);String zone=options.prefs.getString("aiZone52","Full frame");
        String confirmation=options.prefs.getString("aiConfirmMode53","Balanced"),framing=options.prefs.getString("aiFraming53","Full view");
        String config=quality+":"+night+":"+zone+":"+confirmation+":"+framing+":"+options.prefs.getString("localMotionSensitivity","Normal");
        if(!identity.equals(presenceKey)||!mode.equals(previousMode)||test!=previousTest||!config.equals(previousAiConfig)){
            if(!config.equals(previousAiConfig)||!mode.equals(previousMode)||!identity.equals(presenceKey)){hdFallback=false;retryAt=0;pause("Detection settings changed");}
            presence.reset();tracking.reset();detector.reset();previousFrame=null;presenceKey=identity;previousMode=mode;previousTest=test;previousAiConfig=config;lastAlert=0;lastInferenceAt=0;
            diagnostics.edit().putInt("aiConfirm52",0).putString("aiValidation52","Waiting for fresh frames").apply();
        }
        if(hdFallback)quality="SD";
        if(!personMode&&ai!=null){ai.close();ai=null;}
        String arm=arms.get(key);
        boolean eligibleArm=arm!=null&&now-armsAt<=Math.max(120000L,options.pollSeconds()*3000L)&&SecurityPolicy.permitted(personMode?"Person seen":"Motion detected",arm,options.get("stay",true),options.get("away",true),options.get("disarmed",false),false,false,true,true);
        String suppression=options.get("dnd",false)?"Do not disturb enabled":options.quietNow()?"Quiet hours":!eligibleArm?(arm==null?"Alarm mode not yet available":"Notifications disabled or stale for "+arm):"";
        if(!test&&!suppression.isEmpty()){pause("Paused · "+suppression);return null;}
        if(camera!=null&&(!key.equals(camera.key)||!marker.equals(session)))pause("Camera selection changed");
        if(personMode&&ai==null){
            try{ai=new PersonDetector(context);diagnostics.edit().putString("personRuntimeStatus","Isolated CPU engine connected; awaiting inference").apply();}
            catch(Exception|LinkageError e){fallbackAi(e);return null;}
        }
        if(recorder==null){
            if(now<retryAt){report("Retrying camera in "+((retryAt-now+999)/1000)+"s");return null;}
            try{
                for(VivintClient.Camera candidate:vault.cameraInventory(false))if(candidate.key.equals(key)){camera=candidate;break;}
                if(camera==null||!current(marker,key)){pause("Selected camera unavailable or session changed");retryAt=now+15000L;return null;}
                if(!test&&!options.cameraEnabled(AlertExtras.panel(key),camera.name)){pause("Camera notifications disabled");return null;}
                VivintClient.Stream stream=null;
                for(VivintClient.Stream source:camera.streams)if(source.label.startsWith(quality)&&!source.label.contains("without Opus")){stream=source;break;}
                if(stream==null)for(VivintClient.Stream source:camera.streams)if(source.label.startsWith(quality)){stream=source;break;}
                if(stream==null&&"HD".equals(quality))for(VivintClient.Stream source:camera.streams)if(source.label.startsWith("SD")){stream=source;break;}
                if(stream==null){pause("No compatible stream for selected camera");retryAt=now+30000L;return null;}
                diagnostics.edit().putString("aiSource52",stream.label+(hdFallback?" (HD recovery)":("HD".equals(quality)&&!stream.label.startsWith("HD")?" (HD unavailable)":""))).apply();
                session=marker;recorder=new TimeShiftRecorder(context,stream,5,true);report("Connecting to "+camera.name+" · Waiting for first segment");
            }catch(Exception|LinkageError e){if("HD".equals(quality))hdFallback=true;error("Camera startup failed ("+e.getClass().getSimpleName()+")");pause(hdFallback?"Recovering with SD":"Unable to start selected camera");retryAt=now+3000L;}
            return null;
        }
        if(!test&&!options.cameraEnabled(AlertExtras.panel(key),camera.name)){pause("Camera notifications disabled");return null;}
        if(!recorder.healthy()){String reason=recorder.failureReason();if("HD".equals(quality))hdFallback=true;error(reason);pause(hdFallback?"Recorder recovery · SD":reason);retryAt=now+3000L;return null;}
        File latest=recorder.latestSegment();
        if(latest==null){report("Waiting for first complete segment · "+recorder.report());return null;}
        if(System.currentTimeMillis()-latest.lastModified()>15000L){if("HD".equals(quality))hdFallback=true;error("Completed segment is more than 15 seconds old");pause("Stale recording · Reconnecting");retryAt=now+1000L;return null;}
        if(latest.getName().equals(lastSegment))return null;
        lastSegment=latest.getName();
        List<int[]> frames=sample(latest);
        if(frames.isEmpty()){
            diagnostics.edit().putLong("motionDecodeFailures",diagnostics.getLong("motionDecodeFailures",0)+1).apply();
            tracking.reset();diagnostics.edit().putInt("aiConfirm52",0).putString("aiValidation52","Frame decoding failed").apply();
            error("Both Android video decoding methods returned no frame");report("Segment received · Frame decoding failed");return null;
        }
        if(!current(marker,key)){pause("Session or camera changed during decoding");return null;}
        String sensitivity=options.prefs.getString("localMotionSensitivity","Normal");
        int threshold=personMode?("Very high".equals(sensitivity)?25:"High".equals(sensitivity)?40:"Low".equals(sensitivity)?70:55):("Very high".equals(sensitivity)?2:"High".equals(sensitivity)?4:"Low".equals(sensitivity)?15:8);
        String prefix=personMode?"ai51":"basic51";
        int[] triggerFrame=null;PersonDetector.Result triggerResult=null;
        boolean detected=false;int peak=0,people=0,unique=0,repeated=0;long inference=0;
        int[] display=frames.get(frames.size()-1);PersonDetector.Result best=null;
        try{
            for(int[] frame:frames){
                if(!current(marker,key)){pause("Session or camera changed during analysis");return null;}
                if(Arrays.equals(previousFrame,frame)){repeated++;continue;}
                previousFrame=frame.clone();unique++;
                if(personMode){
                    long inferenceStart=SystemClock.elapsedRealtime();
                    if(lastInferenceAt!=0&&inferenceStart-lastInferenceAt<500L)continue;
                    lastInferenceAt=inferenceStart;
                    PersonDetector.Result result=ai.detect(frame,WIDTH,HEIGHT,threshold/100f,night,zone,framing);
                    ArrayList<PersonValidation.Box> candidates=new ArrayList<>();
                    for(PersonDetector.Box b:result.boxes)candidates.add(new PersonValidation.Box(b.bounds.left/WIDTH,b.bounds.top/HEIGHT,b.bounds.right/WIDTH,b.bounds.bottom/HEIGHT,b.confidence));
                    boolean confirmed=tracking.observe(candidates,SystemClock.elapsedRealtime(),confirmation);
                    diagnostics.edit().putInt("aiConfirm52",tracking.streak()).putInt("aiRequired53",PersonValidation.Tracker.required(confirmation)).putLong("aiRejected52",diagnostics.getLong("aiRejected52",0)+result.rejected).putString("aiValidation52",confirmed?"Person confirmed":!candidates.isEmpty()?"Candidate "+tracking.streak()+"/"+PersonValidation.Tracker.required(confirmation)+" · "+result.validation:result.validation).putString("aiNightState52",result.nightState+" · "+framing).apply();
                    if(!MainActivity.visible)decision(confirmed?"Person confirmed":result.validation+" · "+tracking.streak()+"/"+PersonValidation.Tracker.required(confirmation));
                    diagnostics.edit().putString("personRuntimeStatus","AI inference successful · CPU, 1 thread").apply();
                    inference=result.elapsedMs;
                    best=result;display=frame;people=result.boxes.size();
                    peak=Math.max(peak,result.confidence);
                    boolean entered=presence.observe(confirmed||presence.isPresent()&&!candidates.isEmpty(),SystemClock.elapsedRealtime());
                    if(entered&&triggerFrame==null){triggerFrame=frame;triggerResult=result;}
                    detected|=entered;
                    if(entered&&!test)break;
                }else{
                    byte[] luminance=new byte[frame.length];for(int i=0;i<frame.length;i++){int p=frame[i];luminance[i]=(byte)((77*((p>>16)&255)+150*((p>>8)&255)+29*(p&255))>>8);}
                    boolean moved=detector.update(luminance,threshold);if(moved&&triggerFrame==null)triggerFrame=frame;
                    detected|=moved;peak=Math.max(peak,detector.score());
                }
            }
        }catch(Exception|LinkageError e){if(personMode)fallbackAi(e);else{error("Motion analysis failed");pause("Motion analysis failed");}return null;}
        if(unique==0||(personMode&&best==null)){peak=diagnostics.getInt(prefix+"Score",0);people=personMode?diagnostics.getInt("personCount",0):0;}
        long wall=System.currentTimeMillis();
        SharedPreferences.Editor info=diagnostics.edit().putLong("motionFrames",diagnostics.getLong("motionFrames",0)+frames.size()).putLong("motionUniqueFrames",diagnostics.getLong("motionUniqueFrames",0)+unique).putLong("motionDuplicateFrames",diagnostics.getLong("motionDuplicateFrames",0)+repeated).putLong("motionLastFrame",wall).putInt("motionScore",peak).putInt("motionThreshold",threshold).putInt("personCount",personMode?people:0);
        if(best!=null&&personMode)info.putLong("personInferenceMs",inference).putInt("motionScore",best.confidence).putBoolean("aiPresent53",presence.isPresent());
        info.putString("motionActiveError53","None");if(!MainActivity.visible)info.putLong("motionBackgroundFrame53",wall);
        info.putInt(prefix+"Score",personMode&&best!=null?best.confidence:peak).putInt(prefix+"Threshold",threshold).putInt(prefix+"Peak",Math.max(peak,diagnostics.getInt(prefix+"Peak",0)));
        if(detected)info.putLong("motionLastMovement",wall).putLong("motionDetections",diagnostics.getLong("motionDetections",0)+1).putLong(prefix+"Last",wall).putLong(prefix+"Detections",diagnostics.getLong(prefix+"Detections",0)+1);
        info.apply();
        if(test&&MainActivity.motionTestActive()&&(unique>0||preview==null)){if(personMode&&best!=null)display=best.annotate(display,WIDTH,HEIGHT);preview=new Sample(marker,display);}
        report(unique==0?"Repeated image content · Waiting for a changed frame":"Monitoring "+camera.name+" · "+mode+" · "+unique+" unique frame(s)");
        if(test){if(detected)decision((personMode?"Test person detected":"Test movement detected")+(suppression.isEmpty()?" · Test mode, no popup":" · Normal alerts blocked: "+suppression));return null;}
        if(!detected)return null;
        if(!personMode&&lastAlert!=0&&now-lastAlert<60000L){decision("Movement detected · 60-second cooldown");return null;}
        VivintClient.Alert event=new VivintClient.Alert(key+":local-motion:"+wall,camera.name,personMode?"Person seen":"Motion detected",arm,wall);
        if(!options.localMotionMatches(event,marker)){decision("Detection · Notification preferences blocked alert");return null;}
        if(triggerFrame!=null&&!"Text only".equals(options.localPreviewMode())&&!MainActivity.visible&&!options.get("lowMemory",false)&&current(marker,key)){
            try{int[] image=triggerResult==null?triggerFrame:triggerResult.annotate(triggerFrame,WIDTH,HEIGHT);eventPreview=LocalEventPreview.capture(context,event.key,marker,image,latest,recorder.playlist(),"Recorded video".equals(options.localPreviewMode()));}catch(RuntimeException|LinkageError ignored){}
        }
        lastAlert=now;decision((personMode?"Person detected":"Movement detected")+" · Submitting local notification");return event;
    }
    private List<int[]> sample(File file){
        List<int[]> frames=decodeSegment(file);
        if(!frames.isEmpty())return frames;
        MediaMetadataRetriever r=new MediaMetadataRetriever();
        try{
            r.setDataSource(file.getAbsolutePath());
            for(long at:new long[]{0,1000000,2000000}){
                Bitmap bitmap=null,scaled=null;
                try{
                    bitmap=Build.VERSION.SDK_INT>=27?r.getScaledFrameAtTime(at,MediaMetadataRetriever.OPTION_CLOSEST,WIDTH,HEIGHT):r.getFrameAtTime(at,MediaMetadataRetriever.OPTION_CLOSEST);
                    if(bitmap==null)continue;
                    scaled=Bitmap.createScaledBitmap(bitmap,WIDTH,HEIGHT,true);
                    int[] pixels=new int[WIDTH*HEIGHT];scaled.getPixels(pixels,0,WIDTH,0,0,WIDTH,HEIGHT);
                    frames.add(pixels);
                }finally{if(scaled!=null&&scaled!=bitmap)scaled.recycle();if(bitmap!=null)bitmap.recycle();}
            }
        }catch(Exception|LinkageError ignored){}finally{try{r.release();}catch(Exception ignored){}}
        return frames;
    }
    private List<int[]> decodeSegment(File file){
        ArrayList<int[]> frames=new ArrayList<>();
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
            while(!outputDone&&frames.size()<3&&SystemClock.elapsedRealtime()<deadline&&!Thread.currentThread().isInterrupted()){
                if(!inputDone){
                    int index=codec.dequeueInputBuffer(5000);
                    if(index>=0){ByteBuffer input=codec.getInputBuffer(index);if(input==null)break;input.clear();int size=extractor.readSampleData(input,0);
                        if(size<0){codec.queueInputBuffer(index,0,0,0,MediaCodec.BUFFER_FLAG_END_OF_STREAM);inputDone=true;}
                        else{codec.queueInputBuffer(index,0,size,extractor.getSampleTime(),0);extractor.advance();}}
                }
                int index=codec.dequeueOutputBuffer(out,5000);
                if(index>=0){
                    try{
                        if(out.size>0&&(last==Long.MIN_VALUE||out.presentationTimeUs-last>=1000000L)){
                            android.media.Image image=codec.getOutputImage(index);
                            if(image!=null)try{
                                android.media.Image.Plane[] planes=image.getPlanes();android.graphics.Rect crop=image.getCropRect();
                                if(planes.length<3)throw new IllegalStateException("Missing YUV planes");
                                ByteBuffer yb=planes[0].getBuffer(),ub=planes[1].getBuffer(),vb=planes[2].getBuffer();
                                int[] pixels=new int[WIDTH*HEIGHT];
                                for(int y=0;y<HEIGHT;y++)for(int x=0;x<WIDTH;x++){
                                    int sx=crop.left+x*crop.width()/WIDTH,sy=crop.top+y*crop.height()/HEIGHT;
                                    int l=readPlane(planes[0],yb,sx,sy),u=readPlane(planes[1],ub,sx/2,sy/2)-128,v=readPlane(planes[2],vb,sx/2,sy/2)-128;
                                    int yy=Math.max(0,l-16)*298;
                                    pixels[y*WIDTH+x]=0xff000000|(clamp((yy+409*v+128)>>8)<<16)|(clamp((yy-100*u-208*v+128)>>8)<<8)|clamp((yy+516*u+128)>>8);
                                }
                                frames.add(pixels);last=out.presentationTimeUs;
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
    private static int readPlane(android.media.Image.Plane plane,ByteBuffer buffer,int x,int y){int i=buffer.position()+y*plane.getRowStride()+x*plane.getPixelStride();if(i<buffer.position()||i>=buffer.limit())throw new IllegalStateException("Invalid decoder plane");return buffer.get(i)&255;}
    private static int clamp(int value){return Math.max(0,Math.min(255,value));}
    private void fallbackAi(Throwable e){
        String detail=e.getMessage();if(detail==null||detail.isEmpty())detail=e.getClass().getSimpleName();if(detail.length()>200)detail=detail.substring(0,200);
        diagnostics.edit().putString("personRuntimeStatus","AI unavailable: "+detail+" · Basic motion restored").putInt("personCount",0).putLong("personInferenceMs",0).apply();
        if("AI person".equals(options.localDetectionMode()))options.setText("localDetectionMode50","Basic motion");
        error("AI unavailable · "+detail);decision("AI failed · Basic motion restored");pause("AI failed · Basic motion restored");
    }
    void pause(String reason){
        if(ai!=null){ai.close();ai=null;}lastInferenceAt=0;
        if(recorder!=null){recorder.close();recorder=null;}
        camera=null;session="";lastSegment="";detector.reset();previousFrame=null;presence.pause();tracking.reset();diagnostics.edit().putInt("aiConfirm52",0).putBoolean("aiPresent53",false).apply();clearTestSample();report(reason);
    }
    @Override public void close(){clearEventPreview();pause("Stopped");presence.reset();if(ai!=null){ai.close();ai=null;}}
}

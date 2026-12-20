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
    private final PersonValidation.SceneBackground scene=new PersonValidation.SceneBackground();
    private String previousAiConfig="";
    private boolean hdFallback,liveFallback,liveGuard,liveRecordFailed,systemLowMemory;
    private long memoryCheckedAt,statsAt,staleFrames,lastCpuAt,lastCpuMs,lastReceived,recordHealthAt;
    private int sampleInterval=900;
    private long availableMiB;
    private LocalEventPreview pendingLiveClip;
    private long pendingClipDeadline,pendingClipWall;
    private PersonDetector ai;
    private int[] previousFrame;
    private String previousMode="",presenceKey="";
    private boolean previousTest;
    private long lastInferenceAt;
    private TimeShiftRecorder recorder;
    private VivintClient.Camera camera;
    private String session="",lastSegment="",lastReport="",currentKey="";
    private int decodeFails;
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
        if(diagnostics.getBoolean("liveActive54",false)){
            if(options.liveDetectionEngine())options.setText("detectionEngine","Buffered");
            diagnostics.edit().putBoolean("liveActive54",false).putString("liveEngine54","Buffered · Previous live session ended without cleanup").putString("liveFallback54","Previous live session ended without cleanup; select Live again to retry").commit();
        }
    }
    private void report(String value){if(value.equals(lastReport)&&(MainActivity.visible||value.equals(diagnostics.getString("motionBackground53",""))))return;lastReport=value;SharedPreferences.Editor e=diagnostics.edit().putString("localMotion",value);if(!MainActivity.visible)e.putString("motionBackground53",value);e.apply();}
    private void decision(String value){String prefix="AI person".equals(options.localDetectionModeFor(currentKey))?"ai51":"basic51";SharedPreferences.Editor e=diagnostics.edit().putString("motionDecision",value).putString(prefix+"Decision",value);if(!MainActivity.visible)e.putString("motionBackgroundDecision53",value);e.apply();}
    private void error(String value){diagnostics.edit().putString("motionLastError",value).putString("motionActiveError53",value).apply();}
    private boolean current(String marker,String key){return !marker.isEmpty()&&marker.equals(vault.sessionMarker())&&key.equals(options.localMotionCamera(marker))&&MainActivity.motionForegroundAllowed();}
    private void clearPendingLiveClip(){if(pendingLiveClip!=null){pendingLiveClip.close();pendingLiveClip=null;}pendingClipDeadline=0;pendingClipWall=0;}
    private void recordBufferStatus(boolean healthy){
        TimeShiftRecorder r=recorder;if(r==null)return;
        File latest=r.latestSegment();
        diagnostics.edit().putString("liveBufferStatus55",r.recordingEnabled()?(healthy?r.recordingStatus():r.failureReason()):"Recording disabled")
            .putLong("liveBufferDuration55",r.availableMs()).putInt("liveBufferSegments55",r.completedSegments()).putInt("liveBufferFiles55",r.segmentFileCount()).putLong("liveBufferBytes55",r.bufferBytes())
            .putLong("liveBufferLatest55",latest!=null&&latest.isFile()?latest.lastModified():0).apply();
    }
    private void memoryProfile(long now){
        if(memoryCheckedAt!=0&&now-memoryCheckedAt<5000L)return;
        memoryCheckedAt=now;
        android.app.ActivityManager am=context.getSystemService(android.app.ActivityManager.class);
        if(am==null)return;
        android.app.ActivityManager.MemoryInfo info=new android.app.ActivityManager.MemoryInfo();am.getMemoryInfo(info);
        availableMiB=info.availMem/1048576L;systemLowMemory=info.lowMemory;
        int floor=am.isLowRamDevice()||info.totalMem<2500L*1048576L||availableMiB<350?900:info.totalMem<4L*1073741824L?500:333;
        long lastInference="AI person".equals(options.localDetectionModeFor(currentKey))?diagnostics.getLong("personInferenceMs",0):0;
        sampleInterval=Math.max(floor,(int)Math.min(1500L,lastInference*3/4));
        if(recorder!=null&&recorder.liveFrames()!=null)recorder.liveFrames().intervalMs(sampleInterval);
    }
    private void liveStats(LiveFrameSource source,long now){
        if(statsAt!=0&&now-statsAt<1000L)return;
        long cpu=android.os.Process.getElapsedCpuTime(),count=source.received();
        float fps=statsAt==0?0f:1000f*Math.max(0,count-lastReceived)/Math.max(1,now-statsAt);
        int cpuPct=lastCpuAt==0?0:(int)Math.max(0,Math.min(1000,100L*(cpu-lastCpuMs)/Math.max(1,now-lastCpuAt)));
        statsAt=now;lastReceived=count;lastCpuAt=now;lastCpuMs=cpu;
        diagnostics.edit().putLong("liveReceived54",count).putLong("liveSampled54",source.sampled()).putLong("liveReplaced54",source.replaced()).putLong("liveThrottled54",source.throttled()).putLong("liveStale54",staleFrames).putInt("liveFps54",Math.round(fps*10)).putInt("liveCpu54",cpuPct).putLong("liveRam54",availableMiB).putInt("liveInterval54",source.intervalMs()).putLong("liveLastReceive54",source.lastFrameAt()==0?0:System.currentTimeMillis()-Math.max(0,now-source.lastFrameAt())).apply();
    }
    private void fallbackLive(String reason,long now){
        liveFallback=true;
        diagnostics.edit().putString("liveEngine54","Buffered fallback").putString("liveFallback54",reason).apply();
        error(reason);pause("Live stream unavailable · Recovering with buffered engine");retryAt=now+1000L;
    }
    boolean awaitingLiveClip(String block,VivintClient.Alert active,String marker){
        int idx=pendingLiveClip!=null?pendingLiveClip.key.indexOf(":local-motion:"):-1;
        String camKey=idx>0?pendingLiveClip.key.substring(0,idx):"";
        return pendingLiveClip!=null&&recorder!=null&&recorder.liveFrames()!=null&&active!=null&&"Another notification is active".equals(block)&&active.key.equals(pendingLiveClip.key)&&marker.equals(pendingLiveClip.session)&&MainActivity.motionForegroundAllowed()&&"Recorded video".equals(options.localPreviewMode())&&options.localMotionMatches(active,marker)&&!options.get("dnd",false)&&!options.snoozedNow()&&!options.cameraSnoozedNow(camKey)&&!options.quietNow();
    }
    LocalEventPreview pollLiveClip(){
        if(pendingLiveClip==null)return null;
        long now=SystemClock.elapsedRealtime();
        boolean recordingOk=recorder!=null&&recorder.recordingEnabled()&&recorder.healthy();
        recordBufferStatus(recordingOk);
        File latest=recordingOk?recorder.latestSegment():null;
        boolean fresh=latest!=null&&latest.isFile()&&latest.lastModified()>=pendingClipWall+250L;
        if(!fresh&&recordingOk&&now<pendingClipDeadline){
            diagnostics.edit().putString("liveClipStage55","Waiting for segment covering detection").putLong("liveClipWait55",Math.max(0,now-(pendingClipDeadline-6000L))).apply();
            return null;
        }
        LocalEventPreview pending=pendingLiveClip;pendingLiveClip=null;
        LocalEventPreview result;
        long began=SystemClock.elapsedRealtime();
        try{
            if(fresh){
                diagnostics.edit().putString("liveClipStage55","Preparing completed footage").apply();
                result=LocalEventPreview.capture(context,pending.key,pending.session,pending.pixels,latest,recorder.playlist(),true,1500L);
            }else{
                String reason=!recordingOk?"Recording unavailable":latest==null?"No completed recording segment":"No completed segment covering detection";
                result=LocalEventPreview.snapshot(pending.key,pending.session,pending.pixels,reason+" · Snapshot shown");
            }
        }catch(RuntimeException|LinkageError e){result=LocalEventPreview.snapshot(pending.key,pending.session,pending.pixels,"Clip preparation failed ("+e.getClass().getSimpleName()+") · Snapshot shown");}
        finally{pending.close();}
        diagnostics.edit().putString("liveClipStage55",result.status).putLong("liveClipWait55",Math.max(0,began-(pendingClipDeadline-6000L)))
            .putLong("liveClipPrepare55",SystemClock.elapsedRealtime()-began).putLong("liveClipBytes55",result.clipBytes)
            .putLong("liveClipDuration55",result.clipDurationMs).putInt("liveClipSegments55",result.clipSegments).apply();
        try{pause("Paused · Local event preview");}
        catch(RuntimeException|LinkageError e){result.close();return LocalEventPreview.snapshot(pending.key,pending.session,pending.pixels,"Recorder cleanup failed · Snapshot shown");}
        return result;
    }
    VivintClient.Alert tick(String blocked,boolean test,Map<String,String> arms,long armsAt){
        clearEventPreview();clearPendingLiveClip();long now=SystemClock.elapsedRealtime();
        String marker=vault.sessionMarker(),key=options.localMotionCamera(marker);
        currentKey=key;
        if(!test)clearTestSample();
        if(key.isEmpty()){pause("Off · No camera selected");return null;}
        if(!blocked.isEmpty()){pause("Paused · "+blocked);return null;}
        String mode=options.localDetectionModeFor(key);boolean personMode="AI person".equals(mode);
        String identity=marker+":"+key;
        String quality=personMode&&"HD".equals(options.camText("aiQuality",key,"SD"))?"HD":"SD";
        boolean night=options.camBool("aiNight",key,false);String zone=options.aiZoneFor(key);
        String confirmation=options.camText("aiConfirmMode",key,"Balanced"),framing=options.camText("aiFraming",key,"Full view");
        boolean detectPerson=options.camBool("aiDetectPerson",key,true),detectVehicle=options.camBool("aiDetectVehicle",key,false),detectAnimal=options.camBool("aiDetectAnimal",key,false);
        if(!detectPerson&&!detectVehicle&&!detectAnimal)detectPerson=true;
        boolean wantLive=options.liveDetectionEngine();
        boolean alwaysAlert=options.localAlwaysAlertFor(key);
        boolean ignoreStatic=options.camBool("aiIgnoreStatic",key,true);
        String sensitivity=options.camText("localMotionSensitivity",key,"Normal");
        String config=quality+":"+night+":"+zone+":"+confirmation+":"+framing+":"+detectPerson+":"+detectVehicle+":"+detectAnimal+":"+alwaysAlert+":"+ignoreStatic+":"+sensitivity+":"+wantLive+":"+options.localPreviewMode();
        if(!identity.equals(presenceKey)||!mode.equals(previousMode)||test!=previousTest||!config.equals(previousAiConfig)){
            if(!config.equals(previousAiConfig)||!mode.equals(previousMode)||!identity.equals(presenceKey)){hdFallback=false;liveFallback=false;liveRecordFailed=false;retryAt=0;pause("Detection settings changed");diagnostics.edit().putString("liveFallback54","None").apply();}
            presence.reset();tracking.reset();detector.reset();scene.reset();previousFrame=null;presenceKey=identity;previousMode=mode;previousTest=test;previousAiConfig=config;lastAlert=0;lastInferenceAt=0;
            diagnostics.edit().putInt("aiConfirm52",0).putString("aiValidation52","Waiting for fresh frames").apply();
        }
        if(hdFallback)quality="SD";
        if("HD".equals(quality)){
            long hdFailed=context.getSharedPreferences("MainActivity",Context.MODE_PRIVATE).getLong("hdUnavailable:"+key,0);
            if(hdFailed>0&&System.currentTimeMillis()-hdFailed<=30L*24*60*60*1000)quality="SD";
        }
        boolean usingLive=wantLive&&!liveFallback;
        if(!personMode&&ai!=null){ai.close();ai=null;}
        String arm=arms.get(key);
        String effectiveArm=arm!=null?arm:(alwaysAlert?"Disarmed":null);
        boolean eligibleArm=effectiveArm!=null&&(alwaysAlert||now-armsAt<=Math.max(120000L,options.pollSeconds()*3000L))&&SecurityPolicy.permitted(personMode?"Person seen":"Motion detected",effectiveArm,alwaysAlert||options.get("stay",true),alwaysAlert||options.get("away",true),alwaysAlert||options.get("disarmed",false),false,false,true,true);
        String suppression=options.get("dnd",false)?"Do not disturb enabled":options.snoozedNow()?"Alerts snoozed":options.cameraSnoozedNow(key)?"Camera snoozed":options.quietNow()?"Quiet hours":!eligibleArm?(arm==null?"Alarm mode not yet available":"Notifications disabled or stale for "+arm):"";
        if(!test&&!suppression.isEmpty()){pause("Paused · "+suppression);return null;}
        if(camera!=null&&(!key.equals(camera.key)||!marker.equals(session)))pause("Camera selection changed");
        if(usingLive){memoryProfile(now);if(systemLowMemory){pause("Paused · Android reports low available memory");return null;}}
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
                session=marker;
                if(usingLive){
                    liveGuard=diagnostics.edit().putBoolean("liveActive54",true).commit();
                    if(!liveGuard)throw new java.io.IOException("Cannot save live recovery state");
                    boolean record="Recorded video".equals(options.localPreviewMode())&&!liveRecordFailed;
                    recorder=new TimeShiftRecorder(context,stream,5,true,true,record,sampleInterval);
                    statsAt=0;lastCpuAt=0;lastReceived=0;recordHealthAt=now;staleFrames=0;
                    diagnostics.edit().putString("liveEngine54","Live · Hardware decoding preferred").putBoolean("liveRecording54",record).putLong("liveLastReceive54",0)
                        .putString("liveBufferStatus55",record?"Waiting for first completed segment":liveRecordFailed?"Disabled after recording failure":"Disabled by preview selection").putLong("liveBufferDuration55",0).putInt("liveBufferSegments55",0).putInt("liveBufferFiles55",0).putLong("liveBufferBytes55",0).putLong("liveBufferLatest55",0).apply();
                    report("Connecting to "+camera.name+" · Waiting for live frames");
                }else{
                    recorder=new TimeShiftRecorder(context,stream,5,true);
                    diagnostics.edit().putString("liveEngine54",liveFallback?"Buffered fallback":"Buffered").putBoolean("liveRecording54",true).apply();
                    report("Connecting to "+camera.name+" · Waiting for first segment");
                }
            }catch(Exception|LinkageError e){if(usingLive){fallbackLive("Live stream startup failed ("+e.getClass().getSimpleName()+")",now);}else{if("HD".equals(quality))hdFallback=true;error("Camera startup failed ("+e.getClass().getSimpleName()+")");pause(hdFallback?"Recovering with SD":"Unable to start selected camera");retryAt=now+3000L;}}
            return null;
        }
        if(!test&&!options.cameraEnabled(AlertExtras.panel(key),camera.name)){pause("Camera notifications disabled");return null;}
        File latest=null;List<int[]> frames;LiveFrameSource.Frame liveFrame=null;
        if(usingLive){
            if(!recorder.liveHealthy()){fallbackLive(recorder.failureReason(),now);return null;}
            LiveFrameSource source=recorder.liveFrames();liveStats(source,now);
            if(recorder.recordingEnabled()&&now-recordHealthAt>=3000L){
                recordHealthAt=now;
                boolean healthy=recorder.healthy();recordBufferStatus(healthy);
                if(!healthy){
                    liveRecordFailed=true;error("Live recording unavailable · "+recorder.failureReason());pause("Recovering live detection without video recording");retryAt=now+1000L;return null;
                }
            }
            liveFrame=source.take();
            if(liveFrame==null){if(source.received()==0)report("Waiting for first live camera frame");return null;}
            long age=Math.max(0,SystemClock.elapsedRealtime()-liveFrame.receivedAt);
            if(age>1800L){staleFrames++;diagnostics.edit().putLong("liveStale54",staleFrames).apply();return null;}
            diagnostics.edit().putLong("liveFrameAge54",age).apply();
            frames=Collections.singletonList(liveFrame.pixels);
        }else{
            if(!recorder.healthy()){String reason=recorder.failureReason();if("HD".equals(quality))hdFallback=true;error(reason);pause(hdFallback?"Recorder recovery · SD":reason);retryAt=now+3000L;return null;}
            latest=recorder.latestSegment();
            if(latest==null){report("Waiting for first complete segment · "+recorder.report());return null;}
            if(System.currentTimeMillis()-latest.lastModified()>15000L){if("HD".equals(quality))hdFallback=true;error("Completed segment is more than 15 seconds old");pause("Stale recording · Reconnecting");retryAt=now+1000L;return null;}
            if(latest.getName().equals(lastSegment))return null;
            lastSegment=latest.getName();
            frames=sample(latest);
            if(frames.isEmpty()){
                decodeFails++;
                diagnostics.edit().putLong("motionDecodeFailures",diagnostics.getLong("motionDecodeFailures",0)+1).apply();
                tracking.reset();diagnostics.edit().putInt("aiConfirm52",0).putString("aiValidation52","Frame decoding failed").apply();
                error("Both Android video decoding methods returned no frame");
                if("HD".equals(quality)&&decodeFails>=2){
                    hdFallback=true;decodeFails=0;pause("HD frame decoding failed · Recovering with SD");retryAt=now+1000L;return null;
                }
                report("Segment received · Frame decoding failed");return null;
            }
            decodeFails=0;
        }
        if(!current(marker,key)){pause("Session or camera changed during decoding");return null;}
        int threshold=personMode?("Very high".equals(sensitivity)?35:"High".equals(sensitivity)?50:"Low".equals(sensitivity)?72:60):("Very high".equals(sensitivity)?2:"High".equals(sensitivity)?4:"Low".equals(sensitivity)?15:8);
        String prefix=personMode?"ai51":"basic51";
        int[] triggerFrame=null;PersonDetector.Result triggerResult=null;
        boolean detected=false,lingering=false;int peak=0,people=0,unique=0,repeated=0;long inference=0;
        long lingerMs=personMode?options.cameraLingerSeconds(key)*1000L:0L;
        int[] display=frames.get(frames.size()-1);PersonDetector.Result best=null;
        try{
            for(int[] frame:frames){
                if(!current(marker,key)){pause("Session or camera changed during analysis");return null;}
                if(Arrays.equals(previousFrame,frame)){repeated++;if(!usingLive)continue;}else unique++;
                previousFrame=frame;
                if(personMode){
                    long inferenceStart=SystemClock.elapsedRealtime();
                    if(!usingLive&&lastInferenceAt!=0&&inferenceStart-lastInferenceAt<500L)continue;
                    if(ignoreStatic&&!test&&!presence.isPresent()&&tracking.streak()==0&&!scene.checkActivity(frame,WIDTH,HEIGHT)){
                        diagnostics.edit().putString("aiValidation52","Scene still · AI sleeping (CPU saved)").putInt("aiConfirm52",0).apply();
                        display=frame;
                        continue;
                    }
                    lastInferenceAt=inferenceStart;
                    PersonDetector.Result rawResult=ai.detect(frame,WIDTH,HEIGHT,threshold/100f,night,zone,framing,detectPerson,detectVehicle,detectAnimal);
                    ArrayList<PersonValidation.Box> rawCandidates=new ArrayList<>();
                    for(PersonDetector.Box b:rawResult.boxes)rawCandidates.add(new PersonValidation.Box(b.bounds.left/WIDTH,b.bounds.top/HEIGHT,b.bounds.right/WIDTH,b.bounds.bottom/HEIGHT,b.confidence));
                    PersonValidation.SceneBackground.Evaluation bg=ignoreStatic?scene.evaluate(frame,WIDTH,HEIGHT,rawCandidates,presence.isPresent()):null;
                    List<PersonValidation.Box> candidates=bg!=null?bg.active:rawCandidates;
                    int staticRejected=bg!=null?bg.staticRejected:0;
                    PersonDetector.Result result;
                    if(staticRejected>0){
                        ArrayList<PersonDetector.Box> keptBoxes=new ArrayList<>(bg.keptIndices.size());
                        for(int idx:bg.keptIndices)keptBoxes.add(rawResult.boxes.get(idx));
                        String vText=!keptBoxes.isEmpty()?rawResult.validation+" · "+staticRejected+" static rejected":"Rejected static background object";
                        result=new PersonDetector.Result(keptBoxes,rawResult.confidence,rawResult.elapsedMs,rawResult.rejected+staticRejected,vText,rawResult.nightState);
                    }else{
                        result=rawResult;
                    }
                    boolean confirmed=tracking.observe(candidates,SystemClock.elapsedRealtime(),confirmation);
                    String topLabel="person";
                    if(!result.boxes.isEmpty()){
                        PersonDetector.Box topBox=result.boxes.get(0);
                        for(PersonDetector.Box bx:result.boxes)if(bx.confidence>topBox.confidence)topBox=bx;
                        topLabel=topBox.label;
                    }
                    String confirmedName="vehicle".equals(topLabel)?"Vehicle":"animal".equals(topLabel)?"Animal":"Person";
                    diagnostics.edit().putInt("aiConfirm52",tracking.streak()).putInt("aiRequired53",PersonValidation.Tracker.required(confirmation)).putLong("aiRejected52",diagnostics.getLong("aiRejected52",0)+result.rejected).putString("aiValidation52",confirmed?confirmedName+" confirmed":!candidates.isEmpty()?"Candidate "+tracking.streak()+"/"+PersonValidation.Tracker.required(confirmation)+" · "+result.validation:result.validation).putString("aiNightState52",result.nightState+" · "+framing).apply();
                    if(!MainActivity.visible)decision(confirmed?confirmedName+" confirmed":result.validation+" · "+tracking.streak()+"/"+PersonValidation.Tracker.required(confirmation));
                    diagnostics.edit().putString("personRuntimeStatus","AI inference successful · CPU, 1 thread").apply();
                    inference=result.elapsedMs;
                    best=result;display=frame;people=result.boxes.size();
                    peak=Math.max(peak,result.confidence);
                    long nowMs=SystemClock.elapsedRealtime();
                    boolean entered=presence.observe(confirmed||presence.isPresent()&&!candidates.isEmpty(),nowMs);
                    boolean hasPerson=false;
                    for(PersonDetector.Box bx:result.boxes)if("person".equals(bx.label)){hasPerson=true;break;}
                    boolean lingered=!entered&&lingerMs>0&&hasPerson&&presence.checkLingering(nowMs,lingerMs);
                    if((entered||lingered)&&triggerFrame==null){triggerFrame=frame;triggerResult=result;}
                    if(lingered)lingering=true;
                    detected|=entered||lingered;
                    if((entered||lingered)&&!test)break;
                }else{
                    byte[] luminance=new byte[frame.length];for(int i=0;i<frame.length;i++){int p=frame[i];luminance[i]=(byte)((77*((p>>16)&255)+150*((p>>8)&255)+29*(p&255))>>8);}
                    boolean moved=detector.update(luminance,threshold);if(moved&&triggerFrame==null)triggerFrame=frame;
                    detected|=moved;peak=Math.max(peak,detector.score());
                }
            }
        }catch(Exception|LinkageError e){if(personMode)fallbackAi(e);else{error("Motion analysis failed");pause("Motion analysis failed");}return null;}
        if((unique==0&&!usingLive)||(personMode&&best==null)){peak=diagnostics.getInt(prefix+"Score",0);people=personMode?diagnostics.getInt("personCount",0):0;}
        long wall=System.currentTimeMillis();
        SharedPreferences.Editor info=diagnostics.edit().putLong("motionFrames",diagnostics.getLong("motionFrames",0)+frames.size()).putLong("motionUniqueFrames",diagnostics.getLong("motionUniqueFrames",0)+unique).putLong("motionDuplicateFrames",diagnostics.getLong("motionDuplicateFrames",0)+repeated).putLong("motionLastFrame",wall).putInt("motionScore",peak).putInt("motionThreshold",threshold).putInt("personCount",personMode?people:0);
        if(best!=null&&personMode)info.putLong("personInferenceMs",inference).putInt("motionScore",best.confidence).putBoolean("aiPresent53",presence.isPresent());
        info.putString("motionActiveError53","None");if(!MainActivity.visible)info.putLong("motionBackgroundFrame53",wall);
        info.putInt(prefix+"Score",personMode&&best!=null?best.confidence:peak).putInt(prefix+"Threshold",threshold).putInt(prefix+"Peak",Math.max(peak,diagnostics.getInt(prefix+"Peak",0)));
        if(detected)info.putLong("motionLastMovement",wall).putLong("motionDetections",diagnostics.getLong("motionDetections",0)+1).putLong(prefix+"Last",wall).putLong(prefix+"Detections",diagnostics.getLong(prefix+"Detections",0)+1);
        info.apply();
        if(test&&MainActivity.motionTestActive()&&(usingLive||unique>0||preview==null)){if(personMode&&best!=null)display=best.annotate(display,WIDTH,HEIGHT);preview=new Sample(marker,display);}
        report(usingLive?"Live monitoring "+camera.name+" · "+mode:unique==0?"Repeated image content · Waiting for a changed frame":"Monitoring "+camera.name+" · "+mode+" · "+unique+" unique frame(s)");
        if(test){
            String testLabel="person";
            if(best!=null&&!best.boxes.isEmpty()){
                PersonDetector.Box topBox=best.boxes.get(0);
                for(PersonDetector.Box bx:best.boxes)if(bx.confidence>topBox.confidence)topBox=bx;
                testLabel=topBox.label;
            }
            if(detected)decision((personMode?"Test "+testLabel+" detected":"Test movement detected")+(suppression.isEmpty()?" · Test mode, no popup":" · Normal alerts blocked: "+suppression));
            return null;
        }
        if(!detected)return null;
        int cooldownSec=options.cameraCooldownSeconds(key,personMode);
        if(!lingering&&cooldownSec>0&&lastAlert!=0&&now-lastAlert<cooldownSec*1000L){decision("Detection suppressed · "+cooldownSec+"-second cooldown");return null;}
        long eventWall=usingLive&&liveFrame!=null?liveFrame.wallTime:wall;
        if(usingLive&&liveFrame!=null)diagnostics.edit().putLong("liveSampleToConfirm54",Math.max(0,SystemClock.elapsedRealtime()-liveFrame.receivedAt)).apply();
        String aiKind=lingering?"Person lingering":"Person seen";
        String aiWord=lingering?"Person lingering":"Person";
        if(!lingering&&triggerResult!=null&&!triggerResult.boxes.isEmpty()){
            PersonDetector.Box top=triggerResult.boxes.get(0);
            for(PersonDetector.Box b:triggerResult.boxes)if(b.confidence>top.confidence)top=b;
            if("vehicle".equals(top.label)){aiKind="Vehicle seen";aiWord="Vehicle";}
            else if("animal".equals(top.label)){aiKind="Animal seen";aiWord="Animal";}
        }
        VivintClient.Alert event=new VivintClient.Alert(key+":local-motion:"+wall,camera.name,personMode?aiKind:"Motion detected",effectiveArm,eventWall);
        if(!options.localMotionMatches(event,marker)){decision("Detection · Notification preferences blocked alert");return null;}
        if(triggerFrame!=null&&!"Text only".equals(options.localPreviewMode())&&!options.get("lowMemory",false)&&current(marker,key)){
            try{
                int[] image=triggerResult==null?triggerFrame:triggerResult.annotate(triggerFrame,WIDTH,HEIGHT);
                float[] topBox=null;
                if(triggerResult!=null&&!triggerResult.boxes.isEmpty()){
                    PersonDetector.Box bestBox=triggerResult.boxes.get(0);
                    for(PersonDetector.Box b:triggerResult.boxes)if(b.confidence>bestBox.confidence)bestBox=b;
                    topBox=new float[]{bestBox.bounds.left/WIDTH,bestBox.bounds.top/HEIGHT,bestBox.bounds.right/WIDTH,bestBox.bounds.bottom/HEIGHT};
                }
                boolean video="Recorded video".equals(options.localPreviewMode());
                boolean liveMode="Snapshot + Live video".equals(options.localPreviewMode());
                if(usingLive){
                    boolean deferred=video&&recorder.recordingEnabled();
                    eventPreview=LocalEventPreview.snapshot(event.key,marker,image,deferred?"Preparing recent recording · Snapshot shown":video?"Live recording unavailable · Snapshot shown":liveMode?"Detection snapshot · Connecting live video…":"Detection snapshot",topBox);
                    if(deferred){pendingLiveClip=LocalEventPreview.snapshot(event.key,marker,image,"Preparing recent recording",topBox);pendingClipDeadline=SystemClock.elapsedRealtime()+6000L;pendingClipWall=eventWall;
                        diagnostics.edit().putString("liveClipStage55","Awaiting popup handoff").putLong("liveClipWait55",0).putLong("liveClipPrepare55",0).putLong("liveClipBytes55",0).putLong("liveClipDuration55",0).putInt("liveClipSegments55",0).putLong("liveClipFirstFrame55",0).apply();}
                }else if(liveMode){
                    eventPreview=LocalEventPreview.snapshot(event.key,marker,image,"Detection snapshot · Connecting live video…",topBox);
                }else eventPreview=LocalEventPreview.capture(context,event.key,marker,image,latest,recorder.playlist(),video,250L,topBox);
            }catch(RuntimeException|LinkageError ignored){}
        }
        lastAlert=now;decision((personMode?aiWord+" detected":"Movement detected")+" · Submitting local notification");return event;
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
        if(currentKey!=null&&!currentKey.isEmpty()&&"AI person".equals(options.localDetectionModeFor(currentKey))){
            if(options.prefs.contains("localDetectionMode:"+currentKey))options.setCamText("localDetectionMode",currentKey,"Basic motion");
            else options.setText("localDetectionMode","Basic motion");
        }else if("AI person".equals(options.localDetectionMode()))options.setText("localDetectionMode","Basic motion");
        error("AI unavailable · "+detail);decision("AI failed · Basic motion restored");pause("AI failed · Basic motion restored");
    }
    void pause(String reason){
        clearPendingLiveClip();
        if(ai!=null){ai.close();ai=null;}lastInferenceAt=0;
        if(recorder!=null){recorder.close();recorder=null;}
        if(liveGuard){diagnostics.edit().putBoolean("liveActive54",false).commit();liveGuard=false;}
        camera=null;session="";lastSegment="";decodeFails=0;detector.reset();scene.reset();previousFrame=null;presence.pause();tracking.reset();diagnostics.edit().putInt("aiConfirm52",0).putBoolean("aiPresent53",false).apply();clearTestSample();report(reason);
    }
    @Override public void close(){clearEventPreview();pause("Stopped");presence.reset();if(ai!=null){ai.close();ai=null;}}
}

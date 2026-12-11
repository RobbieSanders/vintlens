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

/** Diagnostics and report dialogs. */
abstract class DiagnosticsDialogs extends SettingsScreen {
    String liveEngineReport(SharedPreferences d){
        long last=d.getLong("liveLastReceive54",0);
        return "Selected: "+(alerts.liveDetectionEngine()?"Live":"Buffered")+" · Last active: "+d.getString("liveEngine54","Not started")
            +"\nLive recovery: "+d.getString("liveFallback54","None")
            +"\nLast decoder frame: "+(last==0?"None":EventTimestamp.display(last))
            +"\nDecoder frames/s: "+String.format(Locale.US,"%.1f",d.getInt("liveFps54",0)/10f)+" · Sample interval: "+d.getInt("liveInterval54",0)+" ms"
            +"\nReceived: "+d.getLong("liveReceived54",0)+" · Sampled: "+d.getLong("liveSampled54",0)
            +"\nSuperseded: "+d.getLong("liveReplaced54",0)+" · Throttled: "+d.getLong("liveThrottled54",0)+" · Stale: "+d.getLong("liveStale54",0)
            +"\nLast sample age at analysis: "+d.getLong("liveFrameAge54",0)+" ms"
            +"\nLast sample to confirmation: "+d.getLong("liveSampleToConfirm54",0)+" ms"
            +"\nLast sample to notification: "+d.getLong("liveSampleToPopup54",0)+" ms"
            +"\nAvailable RAM: "+d.getLong("liveRam54",0)+" MiB · Main process CPU: "+d.getInt("liveCpu54",0)+"% of one core (AI process excluded)"
            +"\nRolling recording: "+(d.getBoolean("liveRecording54",false)?"On":"Off")
            +"\nLast buffer check: "+d.getString("liveBufferStatus55","Not checked")
            +"\nCompleted buffer: "+String.format(Locale.US,"%.1f",d.getLong("liveBufferDuration55",0)/1000d)+"s · "+d.getInt("liveBufferSegments55",0)+" segments · "+d.getInt("liveBufferFiles55",0)+" files · "+String.format(Locale.US,"%.2f",d.getLong("liveBufferBytes55",0)/1048576d)+" MiB"
            +"\nLast completed file: "+(d.getLong("liveBufferLatest55",0)==0?"None":EventTimestamp.display(d.getLong("liveBufferLatest55",0)))
            +"\nLast clip preparation: "+d.getString("liveClipStage55","None")+" · Wait "+d.getLong("liveClipWait55",0)+" ms · Copy "+d.getLong("liveClipPrepare55",0)+" ms"
            +"\nPrepared clip: "+String.format(Locale.US,"%.1f",d.getLong("liveClipDuration55",0)/1000d)+"s · "+d.getInt("liveClipSegments55",0)+" segments · "+String.format(Locale.US,"%.2f",d.getLong("liveClipBytes55",0)/1048576d)+" MiB"
            +"\nPlayback: "+d.getString("livePlaybackStage55","Not attempted")+" · First frame "+d.getLong("liveClipFirstFrame55",0)+" ms"
            +"\nMonitoring: "+d.getString("localMotion","Not started")
            +"\nBackground: "+d.getString("motionBackground53","None")
            +"\nPreview: "+d.getString("localPreview53Status","None")
            +"\nTiming starts when a decoded frame is received locally; camera/network delay is not measured. Values show the most recent live session.";
    }
    void showLiveEngineDiagnostics(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        TextView details=text("",14,WHITE);details.setPadding(dp(15),dp(10),dp(15),dp(10));
        ScrollView scroll=new ScrollView(this);scroll.addView(details);
        android.app.AlertDialog dialog=new android.app.AlertDialog.Builder(this).setTitle("Detection engine diagnostics").setView(scroll).setPositiveButton("Close",null).create();
        closeProtectedDialog();protectedDialog=dialog;
        final Runnable[] ticker=new Runnable[1];
        ticker[0]=()->{if(!dialog.isShowing()||!motionSettingsAllowed())return;details.setText(liveEngineReport(getSharedPreferences("alert_diagnostics",MODE_PRIVATE)));ui.postDelayed(ticker[0],1000L);};
        dialog.setOnDismissListener(v->{ui.removeCallbacks(ticker[0]);if(protectedDialog==dialog)protectedDialog=null;});
        dialog.show();ui.post(ticker[0]);
    }
    void showClipDiagnostics(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        SharedPreferences d=getSharedPreferences("alert_diagnostics",MODE_PRIVATE);
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Recording request diagnostics").setMessage(clipReport(d)).setPositiveButton("Close",null).show();
    }
    void showNotificationDiagnostics(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        String report=notificationReport(getSharedPreferences("alert_diagnostics",MODE_PRIVATE));
        TextView details=text(report,15,WHITE);details.setPadding(dp(12),dp(8),dp(12),dp(8));
        ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(details);
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Notification diagnostics")
            .setView(scroll).setPositiveButton("Close",null)
            .setNeutralButton("Refresh report",(dialog,which)->showNotificationDiagnostics()).show();
    }
    String clipReport(SharedPreferences d){
        return d.getString("clipRequestState","No recording requested yet")+"\n\n"+d.getString("clipTiming","No timing yet")+"\n\nLocal rewind: "+d.getString("shiftTiming","Not tested")+"\nBuffer: "+d.getString("shiftBuffer","Not tested")+"\n\nLive camera: "+d.getString("liveTiming","Not tested")+"\n\nRecent camera pages:\n"+d.getString("liveHistory","None yet")+"\n\nDashboard cameras:\n"+d.getString("gridTiming","Not tested");
    }
    String notificationReport(SharedPreferences d){
        long attempt=d.getLong("lastAttempt",0),success=d.getLong("lastSuccess",0);
        return "CONNECTION & MONITORING\nMonitoring: "+(AlertService.monitoring()?"Running":"Not running")
            +"\nHistory status: "+d.getString("pollState","No polling result yet")
            +"\nLast poll: "+(attempt==0?"Never":android.text.format.DateFormat.format("MMM d h:mm:ss a",attempt))
            +"\nLast successful sync: "+(success==0?"Never":android.text.format.DateFormat.format("MMM d h:mm:ss a",success))
            +"\n"+d.getString("pollReport","No event counts yet")
            +"\nNew eligible alerts in last poll: "+d.getInt("eligible",0)
            +"\n"+d.getString("filterReport","No filter counts yet")
            +"\n\nLOCAL DETECTION (last background check)\n"+d.getString("motionBackground53","No background check yet")+"\nLast background frame: "+EventTimestamp.display(d.getLong("motionBackgroundFrame53",0))+"\nLast background decision: "+d.getString("motionBackgroundDecision53","None")+"\nLast local preview: "+d.getString("localPreview53Status","None")+"\nEngine: "+d.getString("liveEngine54","Not started")+"\nLive sample-to-popup: "+d.getLong("liveSampleToPopup54",0)+" ms\n\nPOPUP DELIVERY\nLast delivery: "+d.getString("delivery","None")
            +"\nPopup duration: "+durationLabel(alerts.durationSeconds())+" · one alert at a time"
            +"\nPriority decision: "+d.getString("priorityDecision","None")
            +"\nLast popup opened: "+d.getString("popupOpened","None")
            +"\nLast popup closed: "+d.getString("popupClosed","None")
            +"\nWindow visibility callback: "+d.getString("windowVisibility","None")
            +"\nPreview state: "+d.getString("previewState","None")
            +"\nPreview lookup: "+d.getString("previewLookup","None")
            +"\nPopup remote focus: "+d.getString("popupFocus","None")
            +"\nAuto-open state: "+d.getString("autoViewState","None")
            +"\n\nREAL-TIME EVENTS\nReal-time subscription: "+d.getString("realtimeState","Disabled")
            +"\nReal-time messages: "+d.getInt("realtimeMessages",0)+" · doorbell signals: "+d.getInt("realtimeDings",0)+" · visitor hints: "+d.getInt("realtimeVisitors",0)
            +"\nLast real-time signal: "+EventTimestamp.display(d.getLong("realtimeLast",0))
            +"\nReal-time decision: "+d.getString("realtimeDecision","None")
            +"\n\nTIMING\nLast delivered source: "+d.getString("eventSource","None")
            +"\nEvent-to-notification latency: "+d.getString("eventLatency","None")
            +"\n"+d.getString("eventTiming","No real event timing yet")
            +"\nLast history request duration: "+d.getLong("lastRequestMs",0)+" ms"
            +"\nRetry backoff: "+d.getString("retryDelay","None")
            +"\nLast real preview source: "+d.getString("previewSource","None")
            +"\nQuiet hours currently: "+(alerts.quietNow()?"Active":"Inactive")
            +"\nOverlay permission: "+(Settings.canDrawOverlays(this)?"Granted":"Not granted")
            +"\nTimezone-free timestamps: "+(alerts.get("historyLocalTime",false)?"TV local time":"UTC")+" (assumption; compare latest received time with Vivint)."
            +"\nNormal polling: "+alerts.pollSeconds()+" seconds after the previous check completes, while TV is awake. Failed requests back off."
            +"\nCounts are from the existing panel history endpoint, not all Vivint recordings. No raw event data or account details are stored.";
    }
    String safeReportText(){
        SharedPreferences d=getSharedPreferences("alert_diagnostics",MODE_PRIVATE),s=securityPrefs();
        String version="?";long code=0;
        try{android.content.pm.PackageInfo info=getPackageManager().getPackageInfo(getPackageName(),0);version=info.versionName;code=Build.VERSION.SDK_INT>=28?info.getLongVersionCode():info.versionCode;}catch(Exception ignored){}
        android.app.ActivityManager.MemoryInfo memory=new android.app.ActivityManager.MemoryInfo();
        android.app.ActivityManager am=getSystemService(android.app.ActivityManager.class);if(am!=null)am.getMemoryInfo(memory);
        android.util.DisplayMetrics m=getResources().getDisplayMetrics();
        String marker=vault.sessionMarker();
        long days=Math.max(0,(sessionUntil-System.currentTimeMillis()+86399999L)/86400000L);
        String text="VintLens safe diagnostic report\nGenerated: "+android.text.format.DateFormat.format("MMM d h:mm:ss a z",System.currentTimeMillis())
            +"\nContains no passwords, tokens, addresses, camera names, account IDs or video."
            +"\n\n== APP & DEVICE ==\nApp: VintLens for Android TV "+version+" (build "+code+")"
            +"\nDevice: "+Build.MANUFACTURER+" "+Build.MODEL+" · Android "+Build.VERSION.RELEASE+" (API "+Build.VERSION.SDK_INT+")"
            +"\nMemory: "+memory.totalMem/1048576L+" MiB total, "+memory.availMem/1048576L+" MiB free"+(am!=null&&am.isLowRamDevice()?" · low-RAM device":"")+" · CPU cores: "+Runtime.getRuntime().availableProcessors()
            +"\nDisplay: "+m.widthPixels+"x"+m.heightPixels+" @ "+m.densityDpi+" dpi"
            +"\nNotification permission: "+(Build.VERSION.SDK_INT<33||checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)==PackageManager.PERMISSION_GRANTED?"Granted":"Not granted")
            +" · overlay permission: "+(Settings.canDrawOverlays(this)?"Granted":"Not granted")
            +"\n\n== SESSION & SETTINGS ==\nSigned in: "+(vault.exists()?"Yes · full Vivint sign-in expires in "+days+" day(s)":"No")
            +"\nPIN mode: "+pinMode()+" · idle lock "+onOff(alerts.get("idleLock",false))+" · lock after sleep "+onOff(s.getBoolean("sleep",false))
            +"\nCameras discovered: "+allCameras.size()+" · dashboard layout "+capacity()
            +"\nNotifications: "+onOff(alerts.enabled())+" · monitoring "+(AlertService.monitoring()?"running":"stopped")+" · instant alerts "+onOff(alerts.realtime())+" · do not disturb "+onOff(alerts.get("dnd",false))
            +"\nAlert events: doorbell "+onOff(alerts.get("doorbell",true))+", people "+onOff(alerts.get("person",alerts.get("motion",false)))+", lingering "+onOff(alerts.get("linger",true))+", motion "+onOff(alerts.get("motion",false))+" · preset "+alerts.profile()
            +"\nAlarm modes: home "+onOff(alerts.get("stay",true))+", away "+onOff(alerts.get("away",true))+", disarmed "+onOff(alerts.get("disarmed",false))+" · quiet hours "+onOff(alerts.get("quietEnabled",false))
            +"\nPopup: "+(alerts.get("overlay",false)?"over other apps":"in VintLens only")+" · preview "+previewLabel(alerts.previewMode())+" · hands-free "+onOff(alerts.get("passivePopup",false))+" · "+alerts.size()+" "+alerts.position()
            +"\nLocal detection: "+onOff(alerts.localDetectionEnabled())+" · camera "+(alerts.localMotionCamera(marker).isEmpty()?"not selected":"selected")+" · "+alerts.localDetectionMode()+" · "+(alerts.liveDetectionEngine()?"Live":"Buffered")+" engine · preview "+alerts.localPreviewMode()
            +"\n\n== NOTIFICATIONS ==\n"+notificationReport(d)
            +"\n\n== LOCAL DETECTION ENGINE ==\n"+liveEngineReport(d)
            +"\n\n== PLAYBACK & RECORDINGS ==\n"+clipReport(d)
            +"\n\n== RECENT NOTIFICATION DECISIONS ==\n"+new AlertExtras(this).report();
        List<String> names=new ArrayList<>();for(VivintClient.Camera c:allCameras)names.add(c.name);
        return SafeReport.sanitize(text,names);
    }
    static String onOff(boolean on){return on?"On":"Off";}
    void showSafeReport(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        String report=safeReportText();
        TextView details=text(report,13,WHITE);details.setPadding(dp(12),dp(8),dp(12),dp(8));details.setTypeface(android.graphics.Typeface.MONOSPACE);
        ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(details);
        android.app.AlertDialog dialog=new android.app.AlertDialog.Builder(this).setTitle("Safe report")
            .setView(scroll).setPositiveButton("Close",null)
            .setNeutralButton("Copy",(x,w)->{
                ClipboardManager clipboard=getSystemService(ClipboardManager.class);
                if(clipboard!=null){clipboard.setPrimaryClip(ClipData.newPlainText("VintLens safe report",report));Toast.makeText(this,"Safe report copied.",Toast.LENGTH_SHORT).show();}
                else Toast.makeText(this,"Clipboard unavailable on this TV. Use Share or Save.",Toast.LENGTH_LONG).show();
            })
            .setNegativeButton("Share / Save",(x,w)->shareSafeReport(report)).create();
        closeProtectedDialog();protectedDialog=dialog;dialog.show();
    }
    void shareSafeReport(String report){
        String[] choices={"Share with another app","Save to Downloads"};
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Safe report").setItems(choices,(x,which)->{
            if(which==0){
                Intent send=new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT,"VintLens safe report").putExtra(Intent.EXTRA_TEXT,report);
                try{beginPermissionTrip();startActivity(Intent.createChooser(send,"Share safe report"));}
                catch(RuntimeException e){permissionTrip=false;permissionTripUntil=0;Toast.makeText(this,"No app on this TV can receive text. Try Save to Downloads.",Toast.LENGTH_LONG).show();}
                return;
            }
            String name="VintLens-report-"+android.text.format.DateFormat.format("yyyy-MM-dd-HHmmss",System.currentTimeMillis())+".txt";
            try{
                String where;
                if(Build.VERSION.SDK_INT>=29){
                    ContentValues values=new ContentValues();values.put(android.provider.MediaStore.Downloads.DISPLAY_NAME,name);values.put(android.provider.MediaStore.Downloads.MIME_TYPE,"text/plain");
                    Uri uri=getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,values);
                    if(uri==null)throw new java.io.IOException("Downloads unavailable");
                    try(java.io.OutputStream out=getContentResolver().openOutputStream(uri)){if(out==null)throw new java.io.IOException("Downloads unavailable");out.write(report.getBytes(java.nio.charset.StandardCharsets.UTF_8));}
                    where="Downloads/"+name;
                }else{
                    java.io.File dir=getExternalFilesDir(null);if(dir==null)throw new java.io.IOException("Storage unavailable");
                    java.io.File file=new java.io.File(dir,name);
                    try(java.io.FileOutputStream out=new java.io.FileOutputStream(file)){out.write(report.getBytes(java.nio.charset.StandardCharsets.UTF_8));}
                    where=file.getAbsolutePath();
                }
                status.setText("Safe report saved to "+where);
                Toast.makeText(this,"Saved to "+where,Toast.LENGTH_LONG).show();
            }catch(Exception e){Toast.makeText(this,"Could not save the report ("+e.getClass().getSimpleName()+").",Toast.LENGTH_LONG).show();}
        }).setNegativeButton("Cancel",null).show();
    }
    void showRecordingRetrievalReport(){
        if(busy||!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        busy=true;status.setText("Inspecting nested event recording metadata…");final int g=generation;
        worker.execute(()->{
            try{
                VivintClient.Overview value=vault.use(client->client.overview(alerts.get("historyLocalTime",false)));
                String report=value.stats.recordingFields.retrievalReport();
                ui.post(()->{if(!current(g)||!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
                    busy=false;TextView details=text(report,15,WHITE);details.setPadding(dp(12),dp(8),dp(12),dp(8));
                    ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(details);
                    protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Recording retrieval investigation").setView(scroll).setPositiveButton("Close",null).show();
                    status.setText("Recording retrieval investigation ready.");});
            }catch(Exception e){ui.post(()->{if(current(g)&&"settings".equals(screen)){busy=false;status.setText("Recording metadata unavailable. Try again later.");}});}
        });
    }
    void showEventRecordingReport(){
        if(busy||!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        busy=true;status.setText("Inspecting recent camera event metadata…");int g=generation;
        worker.execute(()->{
            try{
                VivintClient.Overview value=vault.use(client->client.overview(alerts.get("historyLocalTime",false)));
                String report=value.stats.recordingFields.report();
                ui.post(()->{
                    if(!current(g)||!"settings".equals(screen))return;
                    busy=false;TextView details=text(report,15,WHITE);details.setPadding(dp(12),dp(8),dp(12),dp(8));
                    ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(details);
                    protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Event recording capability report").setView(scroll).setPositiveButton("Close",null).show();
                    status.setText("Event recording capability report ready.");
                });
            }catch(Exception e){ui.post(()->{if(current(g)&&"settings".equals(screen)){busy=false;status.setText("Event metadata unavailable. Try again later.");}});}
        });
    }
    void showRecordingDiagnostics(){
        if(busy)return;
        busy=true;status.setText("Reading recording capability fields…");
        int g=generation;
        worker.execute(()->{
            try{
                String report=vault.use(VivintClient::recordingDiagnostics);
                ui.post(()->{
                    if(!current(g)||!"settings".equals(screen))return;
                    busy=false;
                    TextView details=new TextView(this);details.setText(report);details.setTextColor(WHITE);
                    details.setTextSize(12);details.setTypeface(android.graphics.Typeface.MONOSPACE);details.setPadding(dp(15),dp(12),dp(15),dp(12));
                    ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(details);
                    protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Camera recording & storage health")
                        .setView(scroll).setPositiveButton("Close",null).show();
                    status.setText("Read-only recording capability report ready.");
                });
            }catch(Exception e){ui.post(()->{if(current(g)&&"settings".equals(screen)){busy=false;status.setText("Recording diagnostics unavailable.");}});}
        });
    }
    void showRecordingStatus(){
        if(busy)return;
        busy=true;status.setText("Checking for a compatible Smart Drive…");int g=generation;
        worker.execute(()->{
            try{
                VivintClient.Overview value=vault.use(client->client.overview(alerts.get("historyLocalTime",false)));
                ui.post(()->{
                    if(!current(g)||!"settings".equals(screen))return;
                    busy=false;overview=value;overviewAt=SystemClock.elapsedRealtime();
                    status.setText(value.dvr?"Smart Drive service found. Secure recorded playback still requires implementation.":"No compatible Smart Drive service reported by Vivint. Live video is available.");
                });
            }catch(Exception e){ui.post(()->{if(current(g)&&"settings".equals(screen)){busy=false;status.setText("Recording compatibility could not be checked.");}});}
        });
    }
}

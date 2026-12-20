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

/** Settings categories and their choice dialogs. */
abstract class SettingsScreen extends ActivityScreens {
    void toggle(String title,String key,boolean def,Runnable changed){
        Switch s=new Switch(this);s.setText(title);s.setTextSize(16);s.setTextColor(WHITE);
        s.setPadding(dp(10),dp(4),dp(10),dp(4));s.setBackground(focusBackground());
        s.setChecked(alerts.get(key,def));s.setFocusable(true);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,dp(46));p.topMargin=dp(6);root.addView(s,p);
        s.setOnCheckedChangeListener((v,on)->{alerts.put(key,on);if(changed!=null)changed.run();});
    }
    void camToggle(String title,String base,String camKey,boolean def,Runnable changed){
        Switch s=new Switch(this);s.setText(title);s.setTextSize(16);s.setTextColor(WHITE);
        s.setPadding(dp(10),dp(4),dp(10),dp(4));s.setBackground(focusBackground());
        s.setChecked(alerts.camBool(base,camKey,def));s.setFocusable(true);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,dp(46));p.topMargin=dp(6);root.addView(s,p);
        s.setOnCheckedChangeListener((v,on)->{alerts.setCamBool(base,camKey,on);if(changed!=null)changed.run();});
    }
    void camObjectToggle(String title,String base,String camKey,boolean def){
        Switch s=new Switch(this);s.setText(title);s.setTextSize(16);s.setTextColor(WHITE);
        s.setPadding(dp(10),dp(4),dp(10),dp(4));s.setBackground(focusBackground());
        s.setChecked(alerts.camBool(base,camKey,def));s.setFocusable(true);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,dp(46));p.topMargin=dp(6);root.addView(s,p);
        s.setOnCheckedChangeListener((v,on)->{
            boolean per="aiDetectPerson".equals(base)?on:alerts.camBool("aiDetectPerson",camKey,true);
            boolean veh="aiDetectVehicle".equals(base)?on:alerts.camBool("aiDetectVehicle",camKey,false);
            boolean ani="aiDetectAnimal".equals(base)?on:alerts.camBool("aiDetectAnimal",camKey,false);
            if(!per&&!veh&&!ani){
                s.setChecked(true);
                status.setText("Keep at least one AI detection type enabled.");
                return;
            }
            alerts.setCamBool(base,camKey,on);
        });
    }
    void chooseCamAlertText(String title,String base,String camKey,String[] values,String def){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        String current=alerts.camText(base,camKey,def);
        int selected=java.util.Arrays.asList(values).indexOf(current);
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle(title).setSingleChoiceItems(values,selected,(d,i)->{
            if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){
                alerts.setCamText(base,camKey,values[i]);
                d.dismiss();showSettings();
            }else d.dismiss();
        }).setNegativeButton("Cancel",null).show();
    }
    void showSettings(){
        if(notificationOnly){finish();return;}
        if(settingsUntil<=SystemClock.elapsedRealtime()){verifySettings();return;}
        if(!unlocked("settings","Settings","Manage your cameras, privacy and notifications",false))return;
        ui.removeCallbacks(settingsExpiry);ui.postDelayed(settingsExpiry,Math.max(1,settingsUntil-SystemClock.elapsedRealtime()));
        LinearLayout shell=new LinearLayout(this);shell.setOrientation(LinearLayout.HORIZONTAL);root.addView(shell,new LinearLayout.LayoutParams(-1,0,1));
        LinearLayout nav=new LinearLayout(this);nav.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams np=new LinearLayout.LayoutParams(dp(180),-1);np.rightMargin=dp(12);shell.addView(nav,np);
        ScrollView scroll=new ScrollView(this);scroll.setFillViewport(true);shell.addView(scroll,new LinearLayout.LayoutParams(0,-1,1));
        LinearLayout content=new LinearLayout(this);content.setOrientation(LinearLayout.VERTICAL);content.setPadding(dp(12),dp(5),dp(12),dp(8));content.setBackground(glass());scroll.addView(content);
        if("Local detection".equals(settingsCategory))settingsCategory="AI camera settings";
        Button chosen=null;
        for(String category:new String[]{"Cameras","Playback","Security","Notifications","AI camera settings","Popups","Diagnostics","Account"}){
            Button b=makeButton((settingsCategory.equals(category)?"●  ":"")+category,()->{settingsCategory=category;showSettings();});
            b.setGravity(Gravity.CENTER_VERTICAL|Gravity.START);LinearLayout.LayoutParams bp=new LinearLayout.LayoutParams(-1,dp(37));bp.bottomMargin=dp(3);nav.addView(b,bp);
            if(settingsCategory.equals(category))chosen=b;
        }
        Button done=makeButton("‹ Cameras",this::showGrid);nav.addView(done,new LinearLayout.LayoutParams(-1,dp(37)));
        root=content;section(settingsCategory);
        switch(settingsCategory){
            case "Cameras":
                button("Refresh cameras ("+allCameras.size()+" found)",this::refreshCameras);
                button("Organize cameras / layout",this::showManage);
                toggle("Activity event thumbnails","activityThumbnails",true,null);
                root.addView(text("Single-camera quality choices are remembered. SD is the default.",14,MUTED));
                break;
            case "Playback":
                section("Live viewing");
                toggleSecurity("Keep screen awake on live cameras","keepAwake",true);
                toggleSecurity("Float controls over video","floatingControls",false);
                toggle("Low-memory mode (single camera dashboard)","lowMemory",false,()->{gridPage=0;});
                int pSec=cameraPrefs().getInt("patrolSeconds",0);
                button("Camera Patrol (auto-cycle pages): "+(pSec>0?"Every "+pSec+" seconds":"Off"),()->{
                    int[] vals={0,10,15,20,30,60};String[] labels={"Off","Every 10 seconds","Every 15 seconds","Every 20 seconds","Every 30 seconds","Every 60 seconds"};
                    int sel=0;for(int i=0;i<vals.length;i++)if(vals[i]==pSec)sel=i;
                    protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Camera Patrol interval").setSingleChoiceItems(labels,sel,(d,i)->{
                        cameraPrefs().edit().putInt("patrolSeconds",vals[i]).apply();d.dismiss();showSettings();
                    }).setNegativeButton("Cancel",null).show();
                });
                root.addView(text("Float controls places controls over the video instead of below it.",14,MUTED));
                button("Check HD on all cameras again",()->{resetHdChecks();status.setText("HD is offered again on every camera that has it. Cameras where HD doesn't play hide it after one try.");});
                root.addView(text("Cameras whose HD stream doesn't play, or plays choppily, hide the HD option for 30 days. Use this after a camera firmware update or Wi-Fi change.",13,MUTED));
                section("Local DVR");
                button("Rewind retention: "+bufferMinutes()+" minutes",this::chooseBufferDuration);
                root.addView(text("Enable DVR from a camera page. Buffered live viewing is muted and delayed. Local footage clears when leaving the camera.",13,MUTED));
                break;
            case "Security":
                String mode=pinMode();
                String summary="strict".equals(mode)?"Ask for PIN every time":"convenience".equals(mode)?"No PIN for live cameras":"Remember my PIN for "+pinDurationLabel();
                root.addView(text(summary,17,ACCENT));
                button("When should we ask for your PIN?",this::chooseMode);
                if("balanced".equals(mode))button("Remember my PIN for: "+pinDurationLabel(),this::chooseDuration);
                root.addView(text("Your PIN is still needed for protected settings. Lock now makes the app ask again immediately.",14,MUTED));
                toggleSecurity("View camera alerts without entering PIN","notification",true);
                toggleSecurity("Ask for PIN after TV wakes up","sleep",false);
                toggle("Ask for PIN after 5 minutes of inactivity","idleLock",false,this::resetIdle);
                button("Change security PIN",this::showChangePin);
                button("Lock now",()->lock("Camera access locked."));
                break;
            case "Notifications":
                if(setupStep>0){renderNotificationSetup();break;}
                boolean setupDone=alerts.get("quickSetupDone",alerts.enabled());
                root.addView(text(notificationSummary(),16,ACCENT));
                Switch enabled=new Switch(this);enabled.setText("Camera notifications");enabled.setTextSize(16);enabled.setTextColor(WHITE);enabled.setPadding(dp(10),dp(4),dp(10),dp(4));enabled.setBackground(focusBackground());enabled.setChecked(alerts.enabled());enabled.setFocusable(true);
                LinearLayout.LayoutParams enabledParams=new LinearLayout.LayoutParams(-1,dp(46));enabledParams.topMargin=dp(6);root.addView(enabled,enabledParams);
                enabled.setOnCheckedChangeListener((v,on)->{
                    if(on&&!alerts.get("quickSetupDone",alerts.enabled())){v.setOnCheckedChangeListener(null);startNotificationSetup();return;}
                    alerts.put("enabled",on);
                    if(on){requestNotificationPermission();AlertService.start(this);}else AlertService.stop(this);
                    showSettings();
                });
                button(setupDone?"Run quick setup again":"Set up notifications (4 quick steps)",this::startNotificationSetup);
                if(alerts.enabled()){
                    long snoozeUntil=alerts.snoozeUntil();
                    if(snoozeUntil>System.currentTimeMillis()){
                        button("Resume alerts (snoozed until "+android.text.format.DateFormat.format("h:mm a",snoozeUntil)+")",()->{alerts.setSnoozeUntil(0L);status.setText("Alerts resumed.");showSettings();});
                    }else{
                        LinearLayout snoozeBar=toolbar();
                        tool(snoozeBar,"Snooze 30m",()->{alerts.setSnoozeUntil(System.currentTimeMillis()+30L*60000L);status.setText("Alerts snoozed for 30 minutes.");showSettings();});
                        tool(snoozeBar,"Snooze 1h",()->{alerts.setSnoozeUntil(System.currentTimeMillis()+60L*60000L);status.setText("Alerts snoozed for 1 hour.");showSettings();});
                        tool(snoozeBar,"Snooze 2h",()->{alerts.setSnoozeUntil(System.currentTimeMillis()+120L*60000L);status.setText("Alerts snoozed for 2 hours.");showSettings();});
                    }
                }
                button((notificationAdvanced?"▾  Hide":"▸  Show")+" advanced settings",()->{notificationAdvanced=!notificationAdvanced;showSettings();});
                if(!notificationAdvanced){
                    root.addView(text("Quick setup covers cameras, events, alarm modes and how alerts appear. Advanced settings has quiet hours, instant alerts, sound, presets and history.",13,MUTED));
                    break;
                }
                section("General");
                toggle("Do not disturb","dnd",false,null);
                toggle("Instant alerts when available","realtime",false,null);
                root.addView(text("Receives camera updates as they happen. Regular event checks continue if instant updates are unavailable.",13,MUTED));
                toggle("Play notification sound","chime",false,null);
                section("Which events to show");
                button("Alert preset: "+alerts.profile(),()->chooseAlertText("Alert preset","profile",new String[]{"Casual","Balanced","Security"}));
                button("Choose cameras",this::chooseAlertCameras);
                toggle("Doorbell rings","doorbell",true,null);
                toggle("People detected","person",alerts.get("motion",false),null);
                toggle("People lingering","linger",true,null);
                toggle("Other motion","motion",false,null);
                section("When to notify");
                toggle("Home / Armed Stay","stay",true,null);
                toggle("Away / Armed Away","away",true,null);
                toggle("Disarmed","disarmed",false,null);
                section("Quiet hours");
                Switch quiet=new Switch(this);quiet.setText("Schedule quiet hours");quiet.setTextSize(16);quiet.setTextColor(WHITE);quiet.setPadding(dp(10),dp(4),dp(10),dp(4));quiet.setBackground(focusBackground());quiet.setChecked(alerts.get("quietEnabled",false));quiet.setFocusable(true);
                LinearLayout.LayoutParams quietParams=new LinearLayout.LayoutParams(-1,dp(46));quietParams.topMargin=dp(6);root.addView(quiet,quietParams);
                LinearLayout schedule=new LinearLayout(this);schedule.setOrientation(LinearLayout.VERTICAL);root.addView(schedule,new LinearLayout.LayoutParams(-1,-2));
                LinearLayout notificationContent=root;root=schedule;
                button("Starts at "+minuteLabel(alerts.quietStart()),()->chooseQuietTime(true));
                button("Ends at "+minuteLabel(alerts.quietEnd()),()->chooseQuietTime(false));
                toggle("Allow highest-priority alerts","quietOverride",false,null);
                root=notificationContent;schedule.setVisibility(quiet.isChecked()?View.VISIBLE:View.GONE);
                quiet.setOnCheckedChangeListener((v,on)->{alerts.put("quietEnabled",on);schedule.setVisibility(on?View.VISIBLE:View.GONE);});
                section("Local AI detection zone (this TV only)");
                button("Edit AI zone (D-pad): "+DetectionZones.summary(alerts.aiZoneFor(alerts.localMotionCamera(vault.sessionMarker()))),this::showZoneEditor);
                button("Open AI camera settings",()->{settingsCategory="AI camera settings";showSettings();});
                root.addView(text("Zones apply only to VintLens’s on-device AI on this TV and do not change your Vivint app settings.",13,MUTED));
                section("Manage alerts");
                button("Notification history",this::showAlertHistory);
                button("Popup appearance & tests",()->{settingsCategory="Popups";showSettings();});
                break;
            case "AI camera settings":{
                final String camKey=alerts.localMotionCamera(vault.sessionMarker());
                final String camLabel=localMotionLabel();
                section("On-device AI & detection zones (this TV only)");
                root.addView(text("These settings and zones control VintLens’s offline AI on this TV — they do not modify your Vivint app settings. Every AI setting below is remembered individually per camera.",13,MUTED));
                toggle("Enable local AI & motion detection","localDetectionEnabled",true,this::showSettings);
                button("Camera: "+camLabel,this::chooseLocalMotionCamera);
                if(alerts.localDetectionEnabled()){
                    section("Per-camera AI settings · "+(camKey.isEmpty()?"Default":camLabel));
                    String camMode=alerts.localDetectionModeFor(camKey);
                    String camSens=alerts.camText("localMotionSensitivity",camKey,"Normal");
                    button("Detection mode: "+camMode,()->chooseCamAlertText(camLabel+" · Detection mode","localDetectionMode",camKey,new String[]{"Basic motion","AI person"},"Basic motion"));
                    button("Sensitivity: "+camSens,()->chooseCamAlertText(camLabel+" · Sensitivity","localMotionSensitivity",camKey,new String[]{"Low","Normal","High","Very high"},"Normal"));
                    if("AI person".equals(camMode)){
                        camObjectToggle("Detect people","aiDetectPerson",camKey,true);
                        camObjectToggle("Detect vehicles (cars, trucks, bikes)","aiDetectVehicle",camKey,false);
                        camObjectToggle("Detect animals (dogs, cats, wildlife)","aiDetectAnimal",camKey,false);
                        button("Edit AI detection zone (D-pad): "+DetectionZones.summary(alerts.aiZoneFor(camKey)),this::showZoneEditor);
                        VivintClient.Camera selectedCam=null;
                        for(VivintClient.Camera c:allCameras)if(c.key.equals(camKey)){selectedCam=c;break;}
                        boolean camHasHd=selectedCam==null||hdAvailable(selectedCam);
                        if(camHasHd){
                            button("AI camera quality: "+alerts.camText("aiQuality",camKey,"SD"),()->chooseCamAlertText(camLabel+" · AI camera quality","aiQuality",camKey,new String[]{"SD","HD"},"SD"));
                        }else{
                            Button sdOnly=button("AI camera quality: SD only (HD unavailable)",()->status.setText("HD is not available on "+camLabel+"; SD is used automatically."));
                            sdOnly.setEnabled(false);sdOnly.setFocusable(false);
                        }
                        camToggle("Ignore static objects (TVs, furniture, parked cars)","aiIgnoreStatic",camKey,true,null);
                        camToggle("Automatic night vision enhancement","aiNight",camKey,false,null);
                        button("AI confirmation: "+alerts.camText("aiConfirmMode",camKey,"Balanced"),()->chooseCamAlertText(camLabel+" · AI confirmation","aiConfirmMode",camKey,new String[]{"Responsive","Balanced","Strict"},"Balanced"));
                        button("AI framing: "+alerts.camText("aiFraming",camKey,"Full view"),()->chooseCamAlertText(camLabel+" · AI framing","aiFraming",camKey,new String[]{"Full view","Center zoom"},"Full view"));
                        int lingerSec=alerts.cameraLingerSeconds(camKey);
                        button("Loitering / lingering alert: "+(lingerSec>0?lingerSec+" seconds":"Off"),()->{
                            int[] vals={0,15,30,60};String[] labels={"Off","15 seconds","30 seconds","60 seconds"};
                            int sel=0;for(int i=0;i<vals.length;i++)if(vals[i]==lingerSec)sel=i;
                            protectedDialog=new android.app.AlertDialog.Builder(this).setTitle(camLabel+" · Loitering threshold").setSingleChoiceItems(labels,sel,(d,i)->{
                                alerts.setCamInt("aiLingerSeconds",camKey,vals[i]);d.dismiss();showSettings();
                            }).setNegativeButton("Cancel",null).show();
                        });
                        root.addView(text("Balanced needs two matching detections within five analyzed frames. Responsive needs one valid detection; Strict needs three consecutive matches. SD is recommended for older TVs.",13,MUTED));
                    }
                    int coolSec=alerts.cameraCooldownSeconds(camKey,"AI person".equals(camMode));
                    button("Alert cooldown: "+(coolSec<=0?"Off (presence-based)":coolSec<60?coolSec+" seconds":coolSec==60?"1 minute":(coolSec/60)+" minutes"),()->{
                        int[] vals={0,15,30,60,120,300};String[] labels={"Off (presence-based)","15 seconds","30 seconds","1 minute","2 minutes","5 minutes"};
                        int sel=0;for(int i=0;i<vals.length;i++)if(vals[i]==coolSec)sel=i;
                        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle(camLabel+" · Alert cooldown").setSingleChoiceItems(labels,sel,(d,i)->{
                            alerts.setCamInt("aiCooldownSeconds",camKey,vals[i]);d.dismiss();showSettings();
                        }).setNegativeButton("Cancel",null).show();
                    });
                    camToggle("Alert always (even when Disarmed)","localAlwaysAlert",camKey,false,null);
                    button("Live detection test",this::showLocalMotionTest);
                    section("Shared schedule & capture engine");
                    button("Popup preview: "+previewLabel(alerts.previewMode())+" (Popups ›)",()->{settingsCategory="Popups";showSettings();});
                    button("Detection engine: "+(alerts.liveDetectionEngine()?"Live":"Buffered"),()->chooseAlertText("Detection engine","detectionEngine",new String[]{"Live","Buffered"}));
                    Switch lq=new Switch(this);lq.setText("Pause Local AI on a schedule");lq.setTextSize(16);lq.setTextColor(WHITE);lq.setPadding(dp(10),dp(4),dp(10),dp(4));lq.setBackground(focusBackground());lq.setChecked(alerts.get("localQuietEnabled",false));lq.setFocusable(true);
                    LinearLayout.LayoutParams lqp=new LinearLayout.LayoutParams(-1,dp(46));lqp.topMargin=dp(6);root.addView(lq,lqp);
                    LinearLayout lqSchedule=new LinearLayout(this);lqSchedule.setOrientation(LinearLayout.VERTICAL);root.addView(lqSchedule,new LinearLayout.LayoutParams(-1,-2));
                    LinearLayout aiContent=root;root=lqSchedule;
                    button("Pause starts at "+minuteLabel(alerts.localQuietStart()),()->chooseLocalQuietTime(true));
                    button("Pause ends at "+minuteLabel(alerts.localQuietEnd()),()->chooseLocalQuietTime(false));
                    root=aiContent;lqSchedule.setVisibility(lq.isChecked()?View.VISIBLE:View.GONE);
                    lq.setOnCheckedChangeListener((v,on)->{alerts.put("localQuietEnabled",on);lqSchedule.setVisibility(on?View.VISIBLE:View.GONE);});
                    button("Detection engine diagnostics",this::showLiveEngineDiagnostics);
                    root.addView(text("Snapshot + Live video shows the AI detection frame immediately, then transitions smoothly into live video. Local AI automatically follows Quiet hours, Snooze and Do Not Disturb under Notifications.",13,MUTED));
                }
                break;
            }
            case "Popups":
                section("Appearance & controls");
                toggle("Show popup over other apps","overlay",false,()->{if(alerts.get("overlay",false)&&!Settings.canDrawOverlays(this))openOverlaySettings();});
                button("Popup preview: "+previewLabel(alerts.previewMode()),this::choosePreviewMode);
                root.addView(text("Applies to both Local AI alerts (including indoor cameras) and Vivint alerts. Recorded clip uses a local 5–10s TV buffer for Local AI; Live video shows the AI snapshot then live stream.",13,MUTED));
                toggle("Hands-free popup","passivePopup",false,null);
                root.addView(text("Off: Dismiss and View live buttons. On: closes automatically without taking remote focus.",13,MUTED));
                section("Placement & timing");
                button("Position: "+alerts.position(),()->chooseAlertText("Popup position","popupPosition",new String[]{"Top right","Top left","Bottom right","Bottom left"}));
                button("Size: "+alerts.size(),()->chooseAlertText("Popup size","popupSize",new String[]{"Small","Medium","Large"}));
                button("Display for: "+durationLabel(alerts.durationSeconds()),this::choosePopupDuration);
                section("Test & permissions");
                if(AlertTiming.TEXT.equals(alerts.previewMode())){
                    root.addView(text("Alert preview is set to Text only, so test popups won't show live video.",13,ACCENT));
                    button("Enable video preview",()->{alerts.previewMode(AlertTiming.RECORDING);showSettings();});
                }
                if(allCameras.size()>1){
                    VivintClient.Camera picked=chosenTestCamera();
                    button("Camera to test: "+(picked!=null?picked.name:"None"),this::chooseTestCamera);
                }
                button("Test popup now",()->testNotification(false));
                button("Test popup in 15 seconds",()->testNotification(true));
                button("Dismiss active popup",()->AlertService.dismiss(this));
                if(alerts.get("overlay",false)&&!Settings.canDrawOverlays(this))button("Allow popups over other apps",this::openOverlaySettings);
                break;
            case "Diagnostics":
                section("Share with the developer");
                button("Safe report (copy, share or save)",this::showSafeReport);
                root.addView(text("App version, TV model and diagnostics in one text, with camera names replaced by numbers and addresses, e-mails, links and IDs removed.",13,MUTED));
                section("Live status reports");
                button("Notification diagnostics",this::showNotificationDiagnostics);
                button("Detection engine diagnostics",this::showLiveEngineDiagnostics);
                button("Recording request diagnostics",this::showClipDiagnostics);
                button("Imported recordings / local playback test",this::showImportedRecordings);
                button((diagnosticsAdvanced?"▾  Hide":"▸  Show")+" advanced troubleshooting",()->{diagnosticsAdvanced=!diagnosticsAdvanced;showSettings();});
                if(diagnosticsAdvanced){
                    section("Popup & polling tuning");
                    toggle("Use software decoder for popup live previews","softwarePreview",false,null);
                    toggle("Reduce popup live preview buffering","fastPreviewBuffer",false,null);
                    button("Backup event check interval: "+alerts.pollSeconds()+" seconds",()->chooseAlertText("Backup event check interval","pollSeconds",new String[]{"15","30","60"}));
                    button("Test popup duration: "+durationLabel(alerts.testDurationSeconds()),()->chooseAlertText("Test duration (seconds)","testDuration",new String[]{"15","30","60","120","180","300"}));
                    button("Popup permissions",this::openOverlaySettings);
                    root.addView(text("Normally leave these unchanged unless troubleshooting popup performance or timing.",13,MUTED));
                    section("Storage & history tools");
                    button("Camera recording & storage health",this::showRecordingDiagnostics);
                    button("Smart Drive compatibility",this::showRecordingStatus);
                    button("Event recording capability report",this::showEventRecordingReport);
                    button("Recording retrieval investigation",this::showRecordingRetrievalReport);
                    toggle("History timestamps without timezone use TV local time","historyLocalTime",false,null);
                    root.addView(text("Default UTC. Only change when timestamps differ from Vivint.",13,MUTED));
                }
                break;
            case "Account":
                long days=Math.max(1,(sessionUntil-System.currentTimeMillis()+86399999L)/86400000L);
                root.addView(text("Full Vivint sign-in expires in "+days+" day(s).",16,ACCENT));
                button("Renew Vivint sign-in now",this::showRenew);
                root.addView(text("Signs in to Vivint again and restarts the 30 days. Your PIN, cameras and settings stay the same. A reminder appears on the dashboard and as a notification during the last three days.",13,MUTED));
                button("Forget session / Sign out",this::confirmSignOut);
                section("Updates");
                root.addView(text(updateDetail,13,MUTED));
                Button checkUpdates=button(updateChecking?"Checking for updates…":"Check for updates",()->checkForUpdates(true));
                checkUpdates.setEnabled(!updateChecking);
                if(availableUpdate!=null)button("How to install VintLens "+availableUpdate,this::showUpdateDialog);
                section("About");renderAbout();break;
            default:renderAbout();

        }
        if(setupFocus!=null){setupFocus.requestFocus();setupFocus=null;}
        else if(chosen!=null)chosen.requestFocus();
    }
    // ---- Notification quick setup: four remote-friendly steps; nothing is saved until Finish ----
    int setupStep,setupEvents,setupWhen,setupPopup;
    boolean notificationAdvanced,diagnosticsAdvanced;
    String testCameraKey="";
    Button setupFocus;
    final Map<String,Boolean> setupCameras=new LinkedHashMap<>();
    static final String[] SETUP_EVENTS={"Doorbell only","Doorbell and people","Doorbell, people and other motion"};
    static final String[] SETUP_PROFILES={"Casual","Balanced","Security"};
    static final String[] SETUP_WHEN={"Always","When the alarm is armed (Home or Away)","Only when armed Away"};
    static final String[] SETUP_POPUP={"Popup over other apps (recommended)","Android notification only"};
    void requestNotificationPermission(){
        if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
            beginPermissionTrip();requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},100);
        }
    }
    String notificationSummary(){
        if(!alerts.enabled())return "Notifications are off.";
        int on=0;for(VivintClient.Camera c:allCameras)if(alerts.cameraEnabled(AlertExtras.panel(c.key),c.name))on++;
        String events=alerts.get("motion",false)?"doorbell, people and motion":alerts.get("person",false)||alerts.get("linger",true)?"doorbell and people":"doorbell only";
        if(!alerts.get("doorbell",true))events=events.replace("doorbell, ","").replace("doorbell and ","").replace("doorbell only","no doorbell");
        String when=alerts.get("disarmed",false)?"always":alerts.get("stay",true)?"when armed":alerts.get("away",true)?"when armed Away":"never (no alarm mode selected)";
        return "On · "+events+" · "+on+" of "+allCameras.size()+" cameras · "+when+" · "+(alerts.get("overlay",false)?"popup over other apps":"Android notification");
    }
    void startNotificationSetup(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        setupCameras.clear();
        for(VivintClient.Camera c:allCameras)setupCameras.put(c.key,alerts.cameraEnabled(AlertExtras.panel(c.key),c.name));
        setupEvents=alerts.get("motion",false)?2:alerts.get("person",false)?1:0;
        setupWhen=alerts.get("disarmed",false)?0:alerts.get("stay",true)?1:2;
        setupPopup=alerts.get("overlay",!alerts.enabled())?0:1;
        setupStep=1;settingsCategory="Notifications";showSettings();
    }
    void setupChoices(String[] options,int selected,java.util.function.IntConsumer choose){
        for(int i=0;i<options.length;i++){
            final int index=i;
            Button b=button((i==selected?"●  ":"○  ")+options[i],()->{choose.accept(index);setupStep++;showSettings();});
            if(i==selected)setupFocus=b;
        }
    }
    void renderNotificationSetup(){
        root.addView(text("Quick setup · Step "+setupStep+" of 4",14,MUTED));
        switch(setupStep){
            case 1:
                root.addView(text("Which cameras should notify you?",20,WHITE));
                for(VivintClient.Camera c:allCameras){
                    Switch s=new Switch(this);s.setText(c.name);s.setTextSize(16);s.setTextColor(WHITE);s.setPadding(dp(10),dp(4),dp(10),dp(4));s.setBackground(focusBackground());s.setFocusable(true);
                    s.setChecked(Boolean.TRUE.equals(setupCameras.get(c.key)));
                    s.setOnCheckedChangeListener((v,on)->setupCameras.put(c.key,on));
                    LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,dp(46));p.topMargin=dp(6);root.addView(s,p);
                }
                setupFocus=button("Next  ›",()->{
                    if(!setupCameras.containsValue(true)){status.setText("Choose at least one camera.");return;}
                    setupStep=2;showSettings();
                });
                break;
            case 2:
                root.addView(text("What should notify you?",20,WHITE));
                setupChoices(SETUP_EVENTS,setupEvents,i->setupEvents=i);
                root.addView(text("\"People\" includes people detected and people lingering. Other motion can be frequent.",13,MUTED));
                break;
            case 3:
                root.addView(text("When should you be notified?",20,WHITE));
                setupChoices(SETUP_WHEN,setupWhen,i->setupWhen=i);
                break;
            default:
                root.addView(text("How should alerts appear?",20,WHITE));
                for(int i=0;i<SETUP_POPUP.length;i++){
                    final int index=i;
                    Button b=button((i==setupPopup?"●  ":"○  ")+SETUP_POPUP[i],()->{setupPopup=index;finishNotificationSetup();});
                    if(i==setupPopup)setupFocus=b;
                }
                root.addView(text("The popup shows over YouTube and other apps, with a camera preview when your PIN is remembered. Android TV then asks you to allow \"Display over other apps\" once.",13,MUTED));
        }
        if(setupStep>1)button("‹  Back",()->{setupStep--;showSettings();});
        button("Cancel",()->{setupStep=0;showSettings();});
    }
    void finishNotificationSetup(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime()){setupStep=0;return;}
        for(VivintClient.Camera c:allCameras){Boolean on=setupCameras.get(c.key);if(on!=null)alerts.put(AlertExtras.cameraKey(AlertExtras.panel(c.key),c.name),on);}
        alerts.applyProfile(SETUP_PROFILES[setupEvents]);
        alerts.prefs.edit().putBoolean("stay",setupWhen<2).putBoolean("away",true).putBoolean("disarmed",setupWhen==0)
            .putBoolean("overlay",setupPopup==0).putBoolean("quickSetupDone",true).putBoolean("enabled",true).apply();
        setupStep=0;notificationAdvanced=false;
        AlertService.start(this);
        status.setText("Notifications are on.");
        if(setupPopup==0&&!Settings.canDrawOverlays(this))openOverlaySettings();
        else requestNotificationPermission();
        showSettings();
    }
    void renderAbout(){
        String ver=appVersion();
        root.addView(text("VintLens · Version "+(ver.isEmpty()?"0.59.3":ver),22,WHITE));
        section("Developer");
        root.addView(text("@1TickRob · Independent software developer\nA community project built for convenient viewing of authorized home cameras on Android TV.",15,MUTED));
        root.addView(text("X / Twitter: @1TickRob",14,ACCENT));
        section("Free & unofficial");
        root.addView(text("Provided free of charge. This independent project is not affiliated with, endorsed by, or supported by Vivint or its affiliates. Vivint and other third-party names belong to their respective owners. Use only accounts and cameras you are authorized to access, and follow applicable laws, privacy obligations and service terms.",14,MUTED));
        section("Safety & disclaimer");
        root.addView(text("Experimental software provided AS IS and AS AVAILABLE, without warranties, including fitness for a particular purpose, reliability, availability or noninfringement. To the extent permitted by law, the authors and contributors disclaim liability for losses arising from use or inability to use this software. Nothing excludes liability that cannot lawfully be excluded. Do not rely on this app for emergency response, alarm monitoring, or critical security decisions. Use the official Vivint app and monitoring service. Alerts, playback availability and compatibility are not guaranteed.",14,MUTED));
        section("Privacy");
        root.addView(text("Your account and compatible camera inventory are retrieved from Vivint. Account session tokens are stored locally using Android Keystore encryption. Your Vivint password is not persisted. Live video uses local network streams; this app has no developer-operated analytics or video upload service. Camera names and layout preferences remain on your device. Anyone with authorized TV access may view cameras according to your PIN settings. Sign out to remove the stored session.",14,MUTED));
        section("Open-source acknowledgments");
        root.addView(text("vivintpy (Nathan Spencer), MIT. LibVLC (VideoLAN and contributors), LGPL; individual modules may carry additional licenses. OkHttp (Square and contributors), Apache 2.0. All third-party license rights remain intact.",14,MUTED));
        button("License notices",this::showLicenses);
    }
    void showLicenses(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        StringBuilder notice=new StringBuilder();
        for(String name:new String[]{"VIVINTPY-MIT.txt","LIBVLC-LGPL.txt","OKHTTP-APACHE.txt","THIRD-PARTY.txt"}){
            try(java.io.InputStream input=getAssets().open("licenses/"+name)){
                java.io.ByteArrayOutputStream output=new java.io.ByteArrayOutputStream();byte[] buf=new byte[4096];int n;
                while((n=input.read(buf))!=-1)output.write(buf,0,n);
                notice.append(name).append("\n").append(output.toString("UTF-8")).append("\n\n");
            }catch(Exception e){notice.append(name).append(": See source repository.\n");}
        }
        TextView detail=text(notice.toString(),12,WHITE);detail.setTextIsSelectable(false);detail.setPadding(dp(12),dp(8),dp(12),dp(8));
        ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(detail);
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("License notices").setView(scroll).setPositiveButton("Close",null).show();
    }
    void toggleSecurity(String title,String key,boolean def){
        Switch s=new Switch(this);s.setText(title);s.setTextColor(WHITE);s.setTextSize(15);s.setPadding(dp(10),dp(3),dp(4),dp(3));s.setBackground(focusBackground());
        s.setChecked(securityPrefs().getBoolean(key,def));s.setFocusable(true);s.setEnabled(!"strict".equals(pinMode())||"keepAwake".equals(key)||"floatingControls".equals(key));
        root.addView(s,new LinearLayout.LayoutParams(-1,dp(46)));
        s.setOnCheckedChangeListener((view,on)->securityPrefs().edit().putBoolean(key,on).apply());
    }
    String pinDurationLabel(){
        int hours=pinHours();return hours>=24&&hours%24==0?(hours/24)+" "+(hours==24?"day":"days"):hours+" "+(hours==1?"hour":"hours");
    }
    void chooseMode(){
        String[] labels={"Never for live cameras (Convenience)","Remember my PIN (Balanced)","Every time I open the app (Strict)"};
        String[] modes={"convenience","balanced","strict"};int selected=Arrays.asList(modes).indexOf(pinMode());
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("When should we ask for your PIN?").setSingleChoiceItems(labels,selected,(dialog,index)->{
            if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime()){dialog.dismiss();return;}
            securityPrefs().edit().putString("mode",modes[index]).apply();dialog.dismiss();grantAfterPin(sessionUntil);showSettings();
        }).setNegativeButton("Cancel",null).show();
    }
    void chooseDuration(){
        int[] hours={1,12,24,168,720};String[] labels={"1 hour","12 hours","24 hours","7 days","30 days"};
        int selected=-1;for(int i=0;i<hours.length;i++)if(hours[i]==pinHours())selected=i;
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("How long should we remember your PIN?").setSingleChoiceItems(labels,selected,(dialog,index)->{
            if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime()){dialog.dismiss();return;}
            securityPrefs().edit().putInt("hours",hours[index]).apply();dialog.dismiss();grantAfterPin(sessionUntil);showSettings();
        }).setNegativeButton("Cancel",null).show();
    }
    String previewLabel(String value){
        if(AlertTiming.RECORDING.equals(value))return "Recorded clip";
        if(AlertTiming.SNAPSHOT.equals(value))return "Snapshot photo";
        if(AlertTiming.LIVE.equals(value))return "Live video";
        return "Text only";
    }
    void choosePreviewMode(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        String[] modes={AlertTiming.LIVE,AlertTiming.RECORDING,AlertTiming.SNAPSHOT,AlertTiming.TEXT};
        String[] labels=new String[modes.length];for(int i=0;i<modes.length;i++)labels[i]=previewLabel(modes[i]);
        int selected=Arrays.asList(modes).indexOf(alerts.previewMode());
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Popup preview (Local AI & Vivint)").setSingleChoiceItems(labels,selected,(d,i)->{
            if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){alerts.previewMode(modes[i]);d.dismiss();showSettings();}else d.dismiss();
        }).setNegativeButton("Cancel",null).show();
    }
    void chooseAlertText(String title,String key,String[] values){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        String current="profile".equals(key)?alerts.profile():"popupPosition".equals(key)?alerts.position():"autoViewDelay".equals(key)?String.valueOf(alerts.autoViewDelaySeconds()):"testDuration".equals(key)?String.valueOf(alerts.testDurationSeconds()):"previewMode".equals(key)?alerts.previewMode():"pollSeconds".equals(key)?String.valueOf(alerts.pollSeconds()):"localMotionSensitivity".equals(key)?alerts.prefs.getString(key,"Normal"):"localDetectionMode".equals(key)?alerts.localDetectionMode():"localPreview".equals(key)?alerts.localPreviewMode():"aiQuality".equals(key)?alerts.prefs.getString(key,"SD"):"aiZone".equals(key)?alerts.prefs.getString(key,"Full frame"):"aiConfirmMode".equals(key)?alerts.prefs.getString(key,"Balanced"):"aiFraming".equals(key)?alerts.prefs.getString(key,"Full view"):"detectionEngine".equals(key)?(alerts.liveDetectionEngine()?"Live":"Buffered"):alerts.size();
        int selected=java.util.Arrays.asList(values).indexOf(current);
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle(title).setSingleChoiceItems(values,selected,(d,i)->{
            if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){
                if("profile".equals(key))alerts.applyProfile(values[i]);else if("previewMode".equals(key))alerts.previewMode(values[i]);else alerts.setText(key,values[i]);
                d.dismiss();showSettings();
            }else d.dismiss();
        }).setNegativeButton("Cancel",null).show();
    }
    void showLocalMotionTest(){
        if(!motionSettingsAllowed())return;
        if(!alerts.enabled()||alerts.localMotionCamera(vault.sessionMarker()).isEmpty()){
            status.setText("Enable camera notifications and select a local motion camera first.");return;
        }
        closeProtectedDialog();motionTestOpen=true;AlertService.start(this);
        LinearLayout panel=new LinearLayout(this);panel.setOrientation(LinearLayout.VERTICAL);panel.setPadding(dp(20),dp(12),dp(20),dp(12));
        ImageView sample=new ImageView(this);sample.setScaleType(ImageView.ScaleType.FIT_CENTER);sample.setContentDescription("Latest locally analyzed camera sample with detection boxes");panel.addView(sample,new LinearLayout.LayoutParams(-1,dp(150)));
        TextView details=text("Starting frame analysis…",15,WHITE);panel.addView(details,new LinearLayout.LayoutParams(-1,-2));
        ProgressBar meter=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);meter.setMax(100);meter.setProgressTintList(android.content.res.ColorStateList.valueOf(ACCENT));panel.addView(meter,new LinearLayout.LayoutParams(-1,dp(12)));
        ScrollView scroll=new ScrollView(this);scroll.addView(panel);
        android.app.AlertDialog dialog=new android.app.AlertDialog.Builder(this).setTitle("Local detection test · "+localMotionLabel()).setView(scroll).setPositiveButton("Close",null).create();
        protectedDialog=dialog;
        final Runnable[] ticker=new Runnable[1];
        ticker[0]=()->{
            if(!dialog.isShowing()||!motionTestActive()){if(dialog.isShowing())dialog.dismiss();return;}
            SharedPreferences d=getSharedPreferences("alert_diagnostics",MODE_PRIVATE);
            String state=d.getString("localMotion","Starting");
            long frames=d.getLong("motionFrames",0),last=d.getLong("motionLastFrame",0),movement=d.getLong("motionLastMovement",0);
            String camMode=alerts.localDetectionModeFor(alerts.localMotionCamera(vault.sessionMarker()));
            boolean ai="AI person".equals(camMode);
            String prefix=ai?"ai51":"basic51";
            int score=d.getInt(prefix+"Score",0),threshold=d.getInt(prefix+"Threshold",0);
            movement=d.getLong(prefix+"Last",0);
            meter.setProgress(score);
            details.setText(state+"\nEngine: "+d.getString("liveEngine54","Not started")+(alerts.liveDetectionEngine()?" · Last frame age: "+d.getLong("liveFrameAge54",0)+" ms":"")+"\nMode: "+camMode+" · "+(ai?"AI confidence":"Movement")+": "+score+"% / "+threshold+"%\nFrames: "+frames+" · Unique: "+d.getLong("motionUniqueFrames",0)+" · Repeated: "+d.getLong("motionDuplicateFrames",0)+"\nDecode failures: "+d.getLong("motionDecodeFailures",0)+" · AI inference: "+d.getLong("personInferenceMs",0)+" ms\n"+(ai?"Valid AI candidates: ":"People: ")+d.getInt("personCount",0)+" · Last frame: "+(last==0?"None":EventTimestamp.display(last))+"\nLast detection: "+(movement==0?"None":EventTimestamp.display(movement))+"\n"+(ai?"Highest AI confidence: ":"Highest movement: ")+d.getInt(prefix+"Peak",0)+"%\n"+(ai?"AI":"Basic")+" detections: "+d.getLong(prefix+"Detections",0)+" · Notifications: "+d.getLong(prefix+"Delivered",0)+"\nLast result: "+d.getString(prefix+"Decision","No detection in this mode")+"\nCurrent error: "+d.getString("motionActiveError53","None")+"\nPrevious error: "+d.getString("motionLastError","None")+"\nAI status: "+d.getString("personRuntimeStatus","Not started")+(ai?"\nAI validation: "+d.getString("aiValidation52","Waiting for frame")+"\nConfirmation: "+d.getInt("aiConfirm52",0)+"/"+d.getInt("aiRequired53",2)+" · Confirmed present: "+(d.getBoolean("aiPresent53",false)?"Yes":"No")+" · Rejected: "+d.getLong("aiRejected52",0)+"\nSource: "+d.getString("aiSource52","Waiting")+" · "+d.getString("aiNightState52","Night enhancement pending"):""));
            int[] frame=LocalMotionMonitor.testSample(vault.sessionMarker());
            android.graphics.Bitmap prevBmp=sample.getTag() instanceof android.graphics.Bitmap?(android.graphics.Bitmap)sample.getTag():null;
            if(frame!=null){
                android.graphics.Bitmap bitmap=android.graphics.Bitmap.createBitmap(frame,LocalMotionMonitor.WIDTH,LocalMotionMonitor.HEIGHT,android.graphics.Bitmap.Config.ARGB_8888);
                sample.setImageBitmap(bitmap);sample.setTag(bitmap);
                if(prevBmp!=null&&prevBmp!=bitmap&&!prevBmp.isRecycled())prevBmp.recycle();
            }else{
                sample.setImageDrawable(null);sample.setTag(null);
                if(prevBmp!=null&&!prevBmp.isRecycled())prevBmp.recycle();
            }
            ui.postDelayed(ticker[0],1000L);
        };
        dialog.setOnDismissListener(d->{
            motionTestOpen=false;LocalMotionMonitor.clearTestSample();ui.removeCallbacks(ticker[0]);
            android.graphics.Bitmap prevBmp=sample.getTag() instanceof android.graphics.Bitmap?(android.graphics.Bitmap)sample.getTag():null;
            sample.setImageDrawable(null);sample.setTag(null);
            if(prevBmp!=null&&!prevBmp.isRecycled())prevBmp.recycle();
            if(protectedDialog==dialog)protectedDialog=null;
        });
        dialog.show();ui.post(ticker[0]);
    }
    String localMotionLabel(){
        String selected=alerts.localMotionCamera(vault.sessionMarker());
        for(VivintClient.Camera camera:allCameras)if(camera.key.equals(selected))return camera.name;
        return "Off";
    }
    void chooseLocalMotionCamera(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        final ArrayList<VivintClient.Camera> list=new ArrayList<>(allCameras);
        String[] names=new String[list.size()+1];names[0]="Off";int selected=0;
        String key=alerts.localMotionCamera(vault.sessionMarker());
        for(int i=0;i<list.size();i++){names[i+1]=list.get(i).name;if(list.get(i).key.equals(key))selected=i+1;}
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Local motion detection · Select an indoor camera")
            .setSingleChoiceItems(names,selected,(d,i)->{
                if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){
                    alerts.setLocalMotionCamera(i==0?"":list.get(i-1).key,vault.sessionMarker());
                    d.dismiss();showSettings();
                }else d.dismiss();
            }).setNegativeButton("Cancel",null).show();
    }
    void chooseAlertCameras(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        final ArrayList<VivintClient.Camera> list=new ArrayList<>(allCameras);
        String[] names=new String[list.size()];boolean[] checked=new boolean[list.size()];
        for(int i=0;i<list.size();i++){VivintClient.Camera c=list.get(i);names[i]=c.name;checked[i]=alerts.cameraEnabled(AlertExtras.panel(c.key),c.name);}
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Camera notifications")
            .setMultiChoiceItems(names,checked,(d,i,on)->checked[i]=on)
            .setPositiveButton("Save",(d,w)->{if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime())
                for(int i=0;i<list.size();i++){VivintClient.Camera c=list.get(i);alerts.put(AlertExtras.cameraKey(AlertExtras.panel(c.key),c.name),checked[i]);}})
            .setNegativeButton("Cancel",null).show();
    }
    String minuteLabel(int minute){return String.format(java.util.Locale.US,"%02d:%02d",minute/60,minute%60);}
    void showZoneEditor(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        final String marker=vault.sessionMarker();
        final String camKey=alerts.localMotionCamera(marker);
        final String camName=localMotionLabel();
        final DetectionZones.Zone initial=DetectionZones.parse(alerts.aiZoneFor(camKey));
        final String[] mode={"include".equals(initial.mode)?"include":"exclude"};
        final boolean[][] grid=DetectionZones.toGrid(initial);
        final int[] cursor={0,0};
        final android.graphics.Bitmap[] frameBmp={null};
        closeProtectedDialog();

        LinearLayout panel=new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(16),dp(10),dp(16),dp(10));
        TextView help=text("D-pad arrows move the yellow square. Press OK to toggle cells. Press Down from the bottom row for buttons. Applies to VintLens local AI only.",13,MUTED);
        panel.addView(help);
        final TextView summaryView=text("",14,ACCENT);
        LinearLayout.LayoutParams sp=new LinearLayout.LayoutParams(-1,-2);sp.topMargin=dp(4);sp.bottomMargin=dp(6);
        panel.addView(summaryView,sp);

        final android.graphics.Paint pFill=new android.graphics.Paint();pFill.setStyle(android.graphics.Paint.Style.FILL);
        final android.graphics.Paint pBorder=new android.graphics.Paint();pBorder.setStyle(android.graphics.Paint.Style.STROKE);pBorder.setStrokeWidth(dp(2));
        final android.graphics.Paint pGrid=new android.graphics.Paint();pGrid.setStyle(android.graphics.Paint.Style.STROKE);pGrid.setColor(0x55ffffff);pGrid.setStrokeWidth(1f);
        final android.graphics.Paint pCursor=new android.graphics.Paint();pCursor.setStyle(android.graphics.Paint.Style.STROKE);pCursor.setColor(0xffffd166);pCursor.setStrokeWidth(dp(3));
        final android.graphics.Paint pText=new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);pText.setColor(0xffa8bdd0);pText.setTextSize(dp(13));pText.setTextAlign(android.graphics.Paint.Align.CENTER);

        final Runnable[] refreshSummary=new Runnable[1];
        final View gridView=new View(this){
            @Override protected void onDraw(android.graphics.Canvas canvas){
                super.onDraw(canvas);
                int w=getWidth(),h=getHeight();
                if(w<=0||h<=0)return;
                canvas.drawColor(0xff0f172a);
                android.graphics.Bitmap bmp=frameBmp[0];
                if(bmp!=null&&!bmp.isRecycled()){
                    canvas.drawBitmap(bmp,null,new android.graphics.Rect(0,0,w,h),null);
                }else{
                    canvas.drawText(camKey.isEmpty()?"Select an AI camera first to preview live image":"Waiting for camera frame… (you can select cells now)",w/2f,h/2f,pText);
                }
                float cw=w/(float)DetectionZones.COLS,ch=h/(float)DetectionZones.ROWS;
                boolean inc="include".equals(mode[0]);
                pFill.setColor(inc?0x554ade80:0x66f87171);
                pBorder.setColor(inc?0xff4ade80:0xfff87171);
                for(int r=0;r<DetectionZones.ROWS;r++){
                    for(int c=0;c<DetectionZones.COLS;c++){
                        float x1=c*cw,y1=r*ch,x2=(c+1)*cw,y2=(r+1)*ch;
                        if(grid[r][c]){
                            canvas.drawRect(x1,y1,x2,y2,pFill);
                            canvas.drawRect(x1+1,y1+1,x2-1,y2-1,pBorder);
                        }
                        canvas.drawRect(x1,y1,x2,y2,pGrid);
                    }
                }
                if(hasFocus()){
                    float x1=cursor[1]*cw,y1=cursor[0]*ch,x2=(cursor[1]+1)*cw,y2=(cursor[0]+1)*ch;
                    canvas.drawRect(x1+dp(2),y1+dp(2),x2-dp(2),y2-dp(2),pCursor);
                }
            }
            @Override protected void onFocusChanged(boolean gain,int dir,android.graphics.Rect prev){
                super.onFocusChanged(gain,dir,prev);invalidate();
            }
            @Override public boolean onKeyDown(int keyCode,KeyEvent event){
                if(keyCode==KeyEvent.KEYCODE_DPAD_LEFT){if(cursor[1]>0){cursor[1]--;invalidate();}return true;}
                if(keyCode==KeyEvent.KEYCODE_DPAD_RIGHT){if(cursor[1]<DetectionZones.COLS-1){cursor[1]++;invalidate();}return true;}
                if(keyCode==KeyEvent.KEYCODE_DPAD_UP){if(cursor[0]>0){cursor[0]--;invalidate();}return true;}
                if(keyCode==KeyEvent.KEYCODE_DPAD_DOWN){if(cursor[0]<DetectionZones.ROWS-1){cursor[0]++;invalidate();return true;}return false;}
                if(keyCode==KeyEvent.KEYCODE_DPAD_CENTER||keyCode==KeyEvent.KEYCODE_ENTER||keyCode==KeyEvent.KEYCODE_NUMPAD_ENTER||keyCode==KeyEvent.KEYCODE_SPACE){
                    grid[cursor[0]][cursor[1]]=!grid[cursor[0]][cursor[1]];
                    if(refreshSummary[0]!=null)refreshSummary[0].run();
                    invalidate();return true;
                }
                return super.onKeyDown(keyCode,event);
            }
            @Override public boolean onTouchEvent(MotionEvent ev){
                if(ev.getAction()==MotionEvent.ACTION_UP&&getWidth()>0&&getHeight()>0){
                    int c=Math.max(0,Math.min(DetectionZones.COLS-1,(int)(ev.getX()*DetectionZones.COLS/getWidth())));
                    int r=Math.max(0,Math.min(DetectionZones.ROWS-1,(int)(ev.getY()*DetectionZones.ROWS/getHeight())));
                    cursor[0]=r;cursor[1]=c;grid[r][c]=!grid[r][c];
                    if(refreshSummary[0]!=null)refreshSummary[0].run();
                    invalidate();return true;
                }
                return true;
            }
        };
        gridView.setFocusable(true);
        gridView.setFocusableInTouchMode(true);
        int previewW=Math.min(dp(480),Math.round(getResources().getDisplayMetrics().widthPixels*0.62f));
        int previewH=Math.round(previewW*9f/16f);
        LinearLayout.LayoutParams gp=new LinearLayout.LayoutParams(previewW,previewH);
        gp.gravity=Gravity.CENTER_HORIZONTAL;
        panel.addView(gridView,gp);

        LinearLayout row=new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams rp=new LinearLayout.LayoutParams(-1,-2);rp.topMargin=dp(10);
        panel.addView(row,rp);

        final Button modeBtn=makeButton("",null);
        refreshSummary[0]=()->{
            int count=DetectionZones.countCells(grid);
            boolean inc="include".equals(mode[0]);
            modeBtn.setText(inc?"Mode: Active (green)":"Mode: Masked (red)");
            summaryView.setText(count==0?"Full frame (no cells selected — detects everywhere)":(inc?"Active zone: only detect inside ":"Masked zone: ignore inside ")+count+(count==1?" cell":" cells"));
        };
        modeBtn.setOnClickListener(v->{mode[0]="include".equals(mode[0])?"exclude":"include";refreshSummary[0].run();gridView.invalidate();});
        Button topBtn=makeButton("Mask top 20%",()->{
            mode[0]="exclude";
            for(int r=0;r<DetectionZones.ROWS;r++)for(int c=0;c<DetectionZones.COLS;c++)grid[r][c]=(r==0);
            refreshSummary[0].run();gridView.invalidate();
        });
        Button clearBtn=makeButton("Full frame",()->{
            for(int r=0;r<DetectionZones.ROWS;r++)for(int c=0;c<DetectionZones.COLS;c++)grid[r][c]=false;
            refreshSummary[0].run();gridView.invalidate();
        });
        LinearLayout.LayoutParams b1=new LinearLayout.LayoutParams(0,dp(42),1.4f);b1.rightMargin=dp(6);
        LinearLayout.LayoutParams b2=new LinearLayout.LayoutParams(0,dp(42),1f);b2.rightMargin=dp(6);
        LinearLayout.LayoutParams b3=new LinearLayout.LayoutParams(0,dp(42),1f);
        row.addView(modeBtn,b1);row.addView(topBtn,b2);row.addView(clearBtn,b3);
        refreshSummary[0].run();

        ScrollView scroll=new ScrollView(this);scroll.addView(panel);
        android.app.AlertDialog dialog=new android.app.AlertDialog.Builder(this)
            .setTitle("Local AI zone (this TV only) · "+(camKey.isEmpty()?"Default":camName))
            .setView(scroll)
            .setPositiveButton("Save zone",(d,w)->{
                if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){
                    String serialized=DetectionZones.serialize(mode[0],DetectionZones.fromGrid(grid));
                    alerts.setAiZoneFor(camKey,serialized);
                    status.setText("Saved local AI zone: "+DetectionZones.summary(serialized));
                    showSettings();
                }
            })
            .setNegativeButton("Cancel",null)
            .create();
        protectedDialog=dialog;

        final boolean liveFeed=alerts.enabled()&&!camKey.isEmpty()&&motionSettingsAllowed();
        if(liveFeed){motionTestOpen=true;AlertService.start(this);}
        final Runnable[] ticker=new Runnable[1];
        ticker[0]=()->{
            if(!dialog.isShowing())return;
            int[] pixels=LocalMotionMonitor.testSample(marker);
            if(pixels!=null){
                android.graphics.Bitmap old=frameBmp[0];
                frameBmp[0]=android.graphics.Bitmap.createBitmap(pixels,LocalMotionMonitor.WIDTH,LocalMotionMonitor.HEIGHT,android.graphics.Bitmap.Config.ARGB_8888);
                if(old!=null&&!old.isRecycled())old.recycle();
                gridView.invalidate();
            }
            if(liveFeed)ui.postDelayed(ticker[0],1000L);
        };
        dialog.setOnDismissListener(d->{
            ui.removeCallbacks(ticker[0]);
            if(liveFeed){motionTestOpen=false;LocalMotionMonitor.clearTestSample();}
            if(frameBmp[0]!=null&&!frameBmp[0].isRecycled())frameBmp[0].recycle();
            frameBmp[0]=null;
            if(protectedDialog==dialog)protectedDialog=null;
        });
        dialog.show();
        gridView.requestFocus();
        ui.post(ticker[0]);
    }
    void chooseQuietTime(boolean start){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        int value=start?alerts.quietStart():alerts.quietEnd();
        protectedDialog=new android.app.TimePickerDialog(this,(view,h,m)->{
            if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){alerts.setMinute(start?"quietStart":"quietEnd",h*60+m);showSettings();}
        },value/60,value%60,true);
        protectedDialog.show();
    }
    void chooseLocalQuietTime(boolean start){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        int value=start?alerts.localQuietStart():alerts.localQuietEnd();
        protectedDialog=new android.app.TimePickerDialog(this,(view,h,m)->{
            if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){alerts.setMinute(start?"localQuietStart":"localQuietEnd",h*60+m);showSettings();}
        },value/60,value%60,true);
        protectedDialog.show();
    }
    void showAlertHistory(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        TextView details=text(new AlertExtras(this).report(),15,WHITE);
        details.setPadding(dp(12),dp(8),dp(12),dp(8));
        ScrollView scroll=new ScrollView(this);scroll.setFocusable(true);scroll.addView(details);
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Notification history (local)")
            .setView(scroll).setPositiveButton("Close",null).setNeutralButton("Refresh",(d,w)->showAlertHistory()).show();
    }
    String durationLabel(int seconds){return seconds<60?seconds+" seconds":seconds==60?"1 minute":(seconds/60)+" minutes";}
    void choosePopupDuration(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        int[] values={15,30,60,120,180,300};
        String[] labels=new String[values.length];
        int selected=0;
        for(int i=0;i<values.length;i++){labels[i]=durationLabel(values[i]);if(values[i]==alerts.durationSeconds())selected=i;}
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Popup duration")
            .setSingleChoiceItems(labels,selected,(dialog,index)->{
                if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime()){dialog.dismiss();return;}
                alerts.durationSeconds(values[index]);dialog.dismiss();showSettings();
            }).setNegativeButton("Cancel",null).show();
    }
    VivintClient.Camera chosenTestCamera(){
        for(VivintClient.Camera c:allCameras)if(c.key.equals(testCameraKey))return c;
        return allCameras.isEmpty()?null:allCameras.get(0);
    }
    void chooseTestCamera(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime()||allCameras.isEmpty())return;
        final ArrayList<VivintClient.Camera> list=new ArrayList<>(allCameras);
        String[] names=new String[list.size()];int selected=0;
        VivintClient.Camera current=chosenTestCamera();
        for(int i=0;i<list.size();i++){names[i]=list.get(i).name;if(current!=null&&list.get(i).key.equals(current.key))selected=i;}
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Camera to test")
            .setSingleChoiceItems(names,selected,(d,i)->{
                if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){testCameraKey=list.get(i).key;d.dismiss();showSettings();}else d.dismiss();
            }).setNegativeButton("Cancel",null).show();
    }
    void testNotification(boolean delayed){
        VivintClient.Camera picked=chosenTestCamera();
        if(picked==null){status.setText("No available cameras.");return;}
        final int request=++testRequest;
        final String camera=picked.name;
        final String key=picked.key;
        if(delayed){
            status.setText(AlertService.test(this,camera,true,key)?"Test in 15 seconds. Open another app now.":"Could not start notification service.");
            return;
        }
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("test","Starting test…").apply();
        if(!AlertService.test(this,camera,false,key)){status.setText("Could not start notification service.");return;}
        status.setText("Testing notification and overlay…");
        for(int i=1;i<=5;i++){
            ui.postDelayed(()->{
                if(request!=testRequest||!"settings".equals(screen)||!visible)return;
                String result=getSharedPreferences("alert_diagnostics",MODE_PRIVATE).getString("test","No result.");
                status.setText(result);
            },i*1000L);
        }
    }
}

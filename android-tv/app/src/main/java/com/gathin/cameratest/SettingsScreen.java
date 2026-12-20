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
        Button chosen=null;
        for(String category:new String[]{"Cameras","Playback","Security","Notifications","Local detection","Popups","Diagnostics","Account"}){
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
                section("Manage alerts");
                button("Notification history",this::showAlertHistory);
                button("Popup appearance & tests",()->{settingsCategory="Popups";showSettings();});
                break;
            case "Local detection":
                section("Monitoring");
                toggle("Enable local detection","localDetectionEnabled",true,this::showSettings);
                button("Camera: "+localMotionLabel(),this::chooseLocalMotionCamera);
                if(alerts.localDetectionEnabled()){
                    button("Detection engine: "+(alerts.liveDetectionEngine()?"Live":"Buffered"),()->chooseAlertText("Detection engine","detectionEngine",new String[]{"Live","Buffered"}));
                    root.addView(text("Live (experimental) analyzes fresh frames without waiting for recording. Buffered is the compatibility engine. Live falls back if the video path fails and pauses when Android reports low memory.",13,MUTED));
                    button("Detection mode: "+alerts.localDetectionMode(),()->chooseAlertText("Detection mode","localDetectionMode",new String[]{"Basic motion","AI person"}));
                    button("Sensitivity: "+alerts.prefs.getString("localMotionSensitivity","Normal"),()->chooseAlertText("Sensitivity","localMotionSensitivity",new String[]{"Low","Normal","High","Very high"}));
                    if("AI person".equals(alerts.localDetectionMode())){
                        toggle("Detect people","aiDetectPerson",true,null);
                        toggle("Detect vehicles (cars, trucks, bikes)","aiDetectVehicle",false,null);
                        toggle("Detect animals (dogs, cats, wildlife)","aiDetectAnimal",false,null);
                        button("AI camera quality: "+alerts.prefs.getString("aiQuality","SD"),()->chooseAlertText("AI camera quality","aiQuality",new String[]{"SD","HD"}));
                        toggle("Automatic night vision enhancement","aiNight",false,null);
                        button("AI confirmation: "+alerts.prefs.getString("aiConfirmMode","Balanced"),()->chooseAlertText("AI confirmation","aiConfirmMode",new String[]{"Responsive","Balanced","Strict"}));
                        button("AI framing: "+alerts.prefs.getString("aiFraming","Full view"),()->chooseAlertText("AI framing","aiFraming",new String[]{"Full view","Center zoom"}));
                        button("Detection area: "+alerts.prefs.getString("aiZone","Full frame"),()->chooseAlertText("Detection area","aiZone",new String[]{"Full frame","Ignore top 20%","Ignore top 35%"}));
                        root.addView(text("Balanced needs two matching detections within five analyzed frames. Responsive needs one valid detection; Strict needs three consecutive matches. Center zoom analyzes the center only, not the edges. SD is recommended for older TVs.",13,MUTED));
                    }
                    button("Live detection test",this::showLocalMotionTest);
                    button("Detection engine diagnostics",this::showLiveEngineDiagnostics);
                    section("Local event preview");
                    button("Preview: "+alerts.localPreviewMode(),()->chooseAlertText("Local alert preview","localPreview",new String[]{"Snapshot","Recorded video","Text only"}));
                    root.addView(text("Snapshot shows the detection frame immediately. With Live, Recorded video prepares recent footage after the alert, then offers replay if available. With Buffered, it uses completed footage. No additional monitoring camera connection.",13,MUTED));
                }
                section("Pause schedule");
                toggle("Alert always (even when Disarmed)","localAlwaysAlert",false,null);
                toggle("Pause local detection during scheduled hours","localQuietEnabled",false,this::showSettings);
                if(alerts.get("localQuietEnabled",false)){
                    button("Pause at "+minuteLabel(alerts.localQuietStart()),()->chooseLocalQuietTime(true));
                    button("Resume at "+minuteLabel(alerts.localQuietEnd()),()->chooseLocalQuietTime(false));
                }
                root.addView(text("Turning detection off or scheduling a pause stops local camera analysis without changing Vivint alerts. Your camera selection is saved. Normal alerts still follow notification and PIN settings.",13,MUTED));
                break;
            case "Popups":
                section("Appearance & controls");
                toggle("Show popup over other apps","overlay",false,()->{if(alerts.get("overlay",false)&&!Settings.canDrawOverlays(this))openOverlaySettings();});
                button("Alert preview: "+previewLabel(alerts.previewMode()),this::choosePreviewMode);
                root.addView(text("Recorded video shows what happened; live video shows what is happening now. If a recording is unavailable, a snapshot or live video may be shown.",13,MUTED));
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
        root.addView(text("VintLens · Version 0.56.4",22,WHITE));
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
        if(AlertTiming.RECORDING.equals(value))return "Recorded video (preferred)";
        if(AlertTiming.SNAPSHOT.equals(value))return "Event photo";
        if(AlertTiming.LIVE.equals(value))return "Live video";
        return "Text only";
    }
    void choosePreviewMode(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        String[] modes={AlertTiming.RECORDING,AlertTiming.LIVE,AlertTiming.SNAPSHOT,AlertTiming.TEXT};
        String[] labels=new String[modes.length];for(int i=0;i<modes.length;i++)labels[i]=previewLabel(modes[i]);
        int selected=Arrays.asList(modes).indexOf(alerts.previewMode());
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Notification preview").setSingleChoiceItems(labels,selected,(d,i)->{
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
            boolean ai="AI person".equals(alerts.localDetectionMode());
            String prefix=ai?"ai51":"basic51";
            int score=d.getInt(prefix+"Score",0),threshold=d.getInt(prefix+"Threshold",0);
            movement=d.getLong(prefix+"Last",0);
            meter.setProgress(score);
            details.setText(state+"\nEngine: "+d.getString("liveEngine54","Not started")+(alerts.liveDetectionEngine()?" · Last frame age: "+d.getLong("liveFrameAge54",0)+" ms":"")+"\nMode: "+alerts.localDetectionMode()+" · "+(ai?"Person confidence":"Movement")+": "+score+"% / "+threshold+"%\nFrames: "+frames+" · Unique: "+d.getLong("motionUniqueFrames",0)+" · Repeated: "+d.getLong("motionDuplicateFrames",0)+"\nDecode failures: "+d.getLong("motionDecodeFailures",0)+" · AI inference: "+d.getLong("personInferenceMs",0)+" ms\n"+(ai?"Valid AI candidates: ":"People: ")+d.getInt("personCount",0)+" · Last frame: "+(last==0?"None":EventTimestamp.display(last))+"\nLast detection: "+(movement==0?"None":EventTimestamp.display(movement))+"\n"+(ai?"Highest person confidence: ":"Highest movement: ")+d.getInt(prefix+"Peak",0)+"%\n"+(ai?"AI":"Basic")+" detections: "+d.getLong(prefix+"Detections",0)+" · Notifications: "+d.getLong(prefix+"Delivered",0)+"\nLast result: "+d.getString(prefix+"Decision","No detection in this mode")+"\nCurrent error: "+d.getString("motionActiveError53","None")+"\nPrevious error: "+d.getString("motionLastError","None")+"\nAI status: "+d.getString("personRuntimeStatus","Not started")+(ai?"\nAI validation: "+d.getString("aiValidation52","Waiting for frame")+"\nConfirmation: "+d.getInt("aiConfirm52",0)+"/"+d.getInt("aiRequired53",2)+" · Confirmed present: "+(d.getBoolean("aiPresent53",false)?"Yes":"No")+" · Rejected: "+d.getLong("aiRejected52",0)+"\nSource: "+d.getString("aiSource52","Waiting")+" · "+d.getString("aiNightState52","Night enhancement pending"):""));
            int[] frame=LocalMotionMonitor.testSample(vault.sessionMarker());
            if(frame!=null){
                android.graphics.Bitmap bitmap=android.graphics.Bitmap.createBitmap(frame,LocalMotionMonitor.WIDTH,LocalMotionMonitor.HEIGHT,android.graphics.Bitmap.Config.ARGB_8888);sample.setImageBitmap(bitmap);
            }else sample.setImageDrawable(null);
            ui.postDelayed(ticker[0],1000L);
        };
        dialog.setOnDismissListener(d->{motionTestOpen=false;LocalMotionMonitor.clearTestSample();ui.removeCallbacks(ticker[0]);sample.setImageDrawable(null);if(protectedDialog==dialog)protectedDialog=null;});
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
    void chooseLocalQuietTime(boolean start){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        int value=start?alerts.localQuietStart():alerts.localQuietEnd();
        protectedDialog=new android.app.TimePickerDialog(this,(view,h,m)->{
            if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){alerts.setMinute(start?"localQuietStart":"localQuietEnd",h*60+m);showSettings();}
        },value/60,value%60,true);
        protectedDialog.show();
    }
    void chooseQuietTime(boolean start){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        int value=start?alerts.quietStart():alerts.quietEnd();
        protectedDialog=new android.app.TimePickerDialog(this,(view,h,m)->{
            if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){alerts.setMinute(start?"quietStart":"quietEnd",h*60+m);showSettings();}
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
        if(delayed){
            status.setText(AlertService.test(this,camera,true)?"Test in 15 seconds. Open another app now.":"Could not start notification service.");
            return;
        }
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("test","Starting test…").apply();
        if(!AlertService.test(this,camera)){status.setText("Could not start notification service.");return;}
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

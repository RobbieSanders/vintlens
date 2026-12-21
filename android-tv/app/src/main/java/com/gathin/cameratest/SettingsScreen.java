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
    // `CATEGORY_IDS` are stable internal keys; labels, icons and descriptions are what people see.
    static final String[] CATEGORY_IDS={"Cameras","Playback","Security","Notifications","AI camera settings","Popups","Diagnostics","Account"};
    static final String[] CATEGORY_LABELS={"Cameras","Video & playback","Privacy & PIN","Notifications","Smart detection","Alert popups","Help & troubleshooting","Account & updates"};
    static final String[] CATEGORY_ICONS={"📷","▶️","🔒","🔔","✨","🪟","🛟","👤"};
    static final String[] CATEGORY_INFO={
        "Refresh your camera list, change the layout and Activity pictures.",
        "How live video plays, instant rewind and fixes for video problems.",
        "When VintLens asks for your PIN.",
        "Choose what alerts you, when it alerts you, and quiet times.",
        "Spots people, vehicles and animals right on this TV — fewer false alarms, nothing sent to the cloud.",
        "Where alerts appear on your TV, how big they are and how long they stay.",
        "Send a problem report or check what’s going on behind the scenes.",
        "Your Vivint sign-in, app updates and information about VintLens."
    };
    /** Tag of the row to focus after the screen rebuilds, so the remote stays where you were. */
    String focusKey;
    boolean aiMoreOpen,aiTechOpen,aboutLegalOpen;
    static int idx(int[] values,int value){for(int i=0;i<values.length;i++)if(values[i]==value)return i;return 0;}
    android.graphics.Typeface medium(){return android.graphics.Typeface.create("sans-serif-medium",android.graphics.Typeface.NORMAL);}
    CharSequence twoLine(String title,String desc,int descColor){
        if(desc==null||desc.isEmpty())return title;
        android.text.SpannableStringBuilder sb=new android.text.SpannableStringBuilder(title);
        sb.append("\n");int start=sb.length();sb.append(desc);
        sb.setSpan(new android.text.style.RelativeSizeSpan(0.82f),start,sb.length(),android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        sb.setSpan(new android.text.style.ForegroundColorSpan(descColor),start,sb.length(),android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        sb.setSpan(new android.text.style.TypefaceSpan("sans-serif"),start,sb.length(),android.text.Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        return sb;
    }
    CharSequence[] described(String[] labels,String[] descs){
        CharSequence[] out=new CharSequence[labels.length];
        for(int i=0;i<labels.length;i++)out[i]=twoLine(labels[i],descs!=null&&i<descs.length?descs[i]:null,0xffb7c8d8);
        return out;
    }
    StateListDrawable navBackground(boolean current){
        StateListDrawable d=new StateListDrawable();
        GradientDrawable focused=shape(0xff263b50,ACCENT);focused.setStroke(dp(2),ACCENT);
        d.addState(new int[]{android.R.attr.state_focused},focused);
        d.addState(new int[]{},current?shape(0xff1e3347,0xff3a5772):shape(0x00000000,0x00000000));
        return d;
    }
    void pageHeader(String icon,String title,String desc){
        LinearLayout h=new LinearLayout(this);h.setOrientation(LinearLayout.HORIZONTAL);h.setGravity(Gravity.CENTER_VERTICAL);
        TextView ic=text(icon,22,WHITE);ic.setGravity(Gravity.CENTER);ic.setBackground(shape(0xff1b3248,0xff4a7090));
        h.addView(ic,new LinearLayout.LayoutParams(dp(46),dp(46)));
        LinearLayout col=new LinearLayout(this);col.setOrientation(LinearLayout.VERTICAL);col.setPadding(dp(14),0,0,0);
        TextView t=text(title,21,WHITE);t.setTypeface(medium());col.addView(t);
        if(desc!=null&&!desc.isEmpty())col.addView(text(desc,13,MUTED));
        h.addView(col,new LinearLayout.LayoutParams(0,-2,1));
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,-2);p.topMargin=dp(6);p.bottomMargin=dp(4);root.addView(h,p);
    }
    void header(String icon,String title,String desc){
        LinearLayout h=new LinearLayout(this);h.setOrientation(LinearLayout.HORIZONTAL);h.setGravity(Gravity.CENTER_VERTICAL);
        TextView ic=text(icon,17,WHITE);ic.setGravity(Gravity.CENTER);ic.setBackground(shape(0xff1b3248,0xff35506b));
        h.addView(ic,new LinearLayout.LayoutParams(dp(38),dp(38)));
        LinearLayout col=new LinearLayout(this);col.setOrientation(LinearLayout.VERTICAL);col.setPadding(dp(12),0,0,0);
        TextView t=text(title,17,WHITE);t.setTypeface(medium());col.addView(t);
        if(desc!=null&&!desc.isEmpty())col.addView(text(desc,13,MUTED));
        h.addView(col,new LinearLayout.LayoutParams(0,-2,1));
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,-2);p.topMargin=dp(20);p.bottomMargin=dp(2);root.addView(h,p);
    }
    void hint(String content){TextView t=text(content,13,MUTED);t.setPadding(dp(4),dp(6),dp(4),0);root.addView(t);}
    Switch switchRow(String title,String desc,boolean checked){
        Switch s=new Switch(this);s.setText(twoLine(title,desc,MUTED));s.setTextSize(15);s.setTextColor(WHITE);s.setTypeface(medium());
        s.setPadding(dp(12),dp(8),dp(12),dp(8));s.setMinHeight(dp(48));s.setBackground(focusBackground());s.setChecked(checked);s.setFocusable(true);
        s.setTag("sw:"+title);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,-2);p.topMargin=dp(6);root.addView(s,p);return s;
    }
    /** A focusable settings row: title, optional explanation, current value pill and an arrow. */
    View row(String icon,String title,String subtitle,String value,Runnable action){
        LinearLayout r=new LinearLayout(this);r.setOrientation(LinearLayout.HORIZONTAL);r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(dp(12),dp(8),dp(10),dp(8));r.setMinimumHeight(dp(48));r.setBackground(focusBackground());r.setFocusable(true);r.setClickable(true);
        if(icon!=null){TextView ic=text(icon,17,WHITE);ic.setGravity(Gravity.CENTER);r.addView(ic,new LinearLayout.LayoutParams(dp(32),-2));}
        LinearLayout col=new LinearLayout(this);col.setOrientation(LinearLayout.VERTICAL);
        TextView t=text(title,15,WHITE);t.setTypeface(medium());col.addView(t);
        if(subtitle!=null&&!subtitle.isEmpty())col.addView(text(subtitle,12,MUTED));
        r.addView(col,new LinearLayout.LayoutParams(0,-2,1));
        if(value!=null&&!value.isEmpty()){
            TextView pill=text(value,13,0xffd8f3ff);pill.setTypeface(medium());pill.setSingleLine(true);pill.setPadding(dp(10),dp(3),dp(10),dp(3));
            GradientDrawable pd=shape(0xff20374c,0xff3d5d79);pd.setCornerRadius(dp(99));pill.setBackground(pd);
            LinearLayout.LayoutParams pp=new LinearLayout.LayoutParams(-2,-2);pp.leftMargin=dp(10);r.addView(pill,pp);
        }
        TextView chev=text("›",20,MUTED);LinearLayout.LayoutParams cp=new LinearLayout.LayoutParams(-2,-2);cp.leftMargin=dp(8);r.addView(chev,cp);
        final String key="row:"+title;r.setTag(key);
        r.setOnClickListener(v->{focusKey=key;action.run();});
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,-2);p.topMargin=dp(6);root.addView(r,p);return r;
    }
    /** One-click picker for 2–6 short choices (left/right on the remote, OK to pick). */
    void segment(String title,String subtitle,String[] labels,int selected,java.util.function.IntConsumer choose){
        LinearLayout box=new LinearLayout(this);box.setOrientation(LinearLayout.VERTICAL);box.setPadding(dp(12),dp(8),dp(12),dp(10));box.setBackground(shape(PANEL,0xff2a384c));
        TextView t=text(title,15,WHITE);t.setTypeface(medium());box.addView(t);
        if(subtitle!=null&&!subtitle.isEmpty())box.addView(text(subtitle,12,MUTED));
        LinearLayout bar=new LinearLayout(this);bar.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams barParams=new LinearLayout.LayoutParams(-1,dp(38));barParams.topMargin=dp(6);box.addView(bar,barParams);
        for(int i=0;i<labels.length;i++){
            final int index=i;final String key="seg:"+title+"#"+i;
            Button b=new Button(this);b.setText(labels[i]);b.setAllCaps(false);b.setTextSize(13);b.setTypeface(medium());b.setSingleLine(true);
            b.setMinHeight(0);b.setMinimumHeight(0);b.setMinWidth(0);b.setMinimumWidth(0);b.setPadding(dp(6),0,dp(6),0);b.setFocusable(true);b.setTag(key);
            if(i==selected){b.setBackground(primaryBackground());b.setTextColor(0xff102031);}else{b.setBackground(focusBackground());b.setTextColor(WHITE);}
            b.setOnClickListener(v->{focusKey=key;choose.accept(index);showSettings();});
            LinearLayout.LayoutParams bp=new LinearLayout.LayoutParams(0,-1,1);bp.setMargins(i==0?0:dp(3),0,i==labels.length-1?0:dp(3),0);bar.addView(b,bp);
        }
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,-2);p.topMargin=dp(6);root.addView(box,p);
    }
    /** Expand/collapse control for rarely-needed options. */
    void more(String label,boolean open,Runnable flip){
        final String key="more:"+label;
        Button b=makeButton((open?"▾   ":"▸   ")+label,()->{focusKey=key;flip.run();showSettings();});
        b.setTextColor(ACCENT);b.setGravity(Gravity.CENTER_VERTICAL|Gravity.START);b.setTag(key);
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,dp(42));p.topMargin=dp(10);root.addView(b,p);
    }
    Button act(String label,Runnable action){
        final String key="btn:"+label;
        Button b=button(label,()->{focusKey=key;action.run();});b.setTag(key);return b;
    }
    void toggle(String title,String key,boolean def,Runnable changed){toggle(title,null,key,def,changed);}
    void toggle(String title,String desc,String key,boolean def,Runnable changed){
        Switch s=switchRow(title,desc,alerts.get(key,def));
        s.setOnCheckedChangeListener((v,on)->{alerts.put(key,on);focusKey="sw:"+title;if(changed!=null)changed.run();});
    }
    void camToggle(String title,String desc,String base,String camKey,boolean def){
        Switch s=switchRow(title,desc,alerts.camBool(base,camKey,def));
        s.setOnCheckedChangeListener((v,on)->{alerts.setCamBool(base,camKey,on);focusKey="sw:"+title;});
    }
    void camObjectToggle(String title,String base,String camKey,boolean def){
        Switch s=switchRow(title,null,alerts.camBool(base,camKey,def));
        s.setOnCheckedChangeListener((v,on)->{
            boolean per="aiDetectPerson".equals(base)?on:alerts.camBool("aiDetectPerson",camKey,true);
            boolean veh="aiDetectVehicle".equals(base)?on:alerts.camBool("aiDetectVehicle",camKey,false);
            boolean ani="aiDetectAnimal".equals(base)?on:alerts.camBool("aiDetectAnimal",camKey,false);
            if(!per&&!veh&&!ani){
                s.setChecked(true);
                status.setText("Pick at least one thing for this camera to look for.");
                return;
            }
            alerts.setCamBool(base,camKey,on);
        });
    }
    void toggleSecurity(String title,String key,boolean def){toggleSecurity(title,null,key,def);}
    void toggleSecurity(String title,String desc,String key,boolean def){
        Switch s=switchRow(title,desc,securityPrefs().getBoolean(key,def));
        s.setEnabled(!"strict".equals(pinMode())||"keepAwake".equals(key)||"floatingControls".equals(key));
        s.setOnCheckedChangeListener((view,on)->securityPrefs().edit().putBoolean(key,on).apply());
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
    void openCategory(String id){settingsCategory=id;focusKey=null;showSettings();}
    void showSettings(){
        if(notificationOnly){finish();return;}
        if(settingsUntil<=SystemClock.elapsedRealtime()){verifySettings();return;}
        if(!unlocked("settings","Settings","Manage your cameras, privacy and notifications",false))return;
        ui.removeCallbacks(settingsExpiry);ui.postDelayed(settingsExpiry,Math.max(1,settingsUntil-SystemClock.elapsedRealtime()));
        LinearLayout shell=new LinearLayout(this);shell.setOrientation(LinearLayout.HORIZONTAL);root.addView(shell,new LinearLayout.LayoutParams(-1,0,1));
        LinearLayout nav=new LinearLayout(this);nav.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams np=new LinearLayout.LayoutParams(dp(210),-1);np.rightMargin=dp(12);shell.addView(nav,np);
        ScrollView scroll=new ScrollView(this);scroll.setFillViewport(true);shell.addView(scroll,new LinearLayout.LayoutParams(0,-1,1));
        LinearLayout content=new LinearLayout(this);content.setOrientation(LinearLayout.VERTICAL);content.setPadding(dp(14),dp(8),dp(14),dp(14));content.setBackground(glass());scroll.addView(content);
        if("Local detection".equals(settingsCategory))settingsCategory="AI camera settings";
        int current=Math.max(0,Arrays.asList(CATEGORY_IDS).indexOf(settingsCategory));
        settingsCategory=CATEGORY_IDS[current];
        Button chosen=null;
        for(int i=0;i<CATEGORY_IDS.length;i++){
            final String category=CATEGORY_IDS[i];
            Button b=makeButton(CATEGORY_ICONS[i]+"   "+CATEGORY_LABELS[i],()->openCategory(category));
            b.setBackground(navBackground(i==current));b.setTextColor(i==current?WHITE:MUTED);
            b.setGravity(Gravity.CENTER_VERTICAL|Gravity.START);LinearLayout.LayoutParams bp=new LinearLayout.LayoutParams(-1,dp(38));bp.bottomMargin=dp(3);nav.addView(b,bp);
            if(i==current)chosen=b;
        }
        Button done=makeButton("‹  Back to cameras",this::showGrid);LinearLayout.LayoutParams dpar=new LinearLayout.LayoutParams(-1,dp(38));dpar.topMargin=dp(10);nav.addView(done,dpar);
        root=content;
        pageHeader(CATEGORY_ICONS[current],CATEGORY_LABELS[current],CATEGORY_INFO[current]);
        switch(settingsCategory){
            case "Cameras":{
                header("📷","Your cameras",allCameras.size()+" camera"+(allCameras.size()==1?"":"s")+" found on your Vivint account.");
                row("🔄","Look for new cameras","Checks your Vivint account for cameras you’ve added or renamed.",allCameras.size()+" found",this::refreshCameras);
                row("🔲","Layout & order","Choose how many cameras show at once and in what order.",null,this::showManage);
                header("🗂️","Activity",null);
                toggle("Show pictures in Activity","Small previews next to each event. Stored on this TV and cleaned up automatically.","activityThumbnails",true,null);
                hint("Each camera remembers whether you last watched it in HD or standard quality.");
                break;
            }
            case "Playback":{
                header("📺","Watching live",null);
                toggleSecurity("Keep the screen on while watching",null,"keepAwake",true);
                toggleSecurity("Show controls on top of the video","Places the buttons over the picture instead of below it.","floatingControls",false);
                toggle("Save memory","Shows one camera at a time on the dashboard. Helpful on older TVs.","lowMemory",false,()->{gridPage=0;});
                final int[] patrolValues={0,10,15,20,30,60};
                segment("Cycle through cameras","Automatically flips between cameras on the dashboard.",new String[]{"Off","10s","15s","20s","30s","60s"},
                    idx(patrolValues,cameraPrefs().getInt("patrolSeconds",0)),i->cameraPrefs().edit().putInt("patrolSeconds",patrolValues[i]).apply());
                header("⏪","Instant rewind","Turn on rewind from a camera’s page to scroll back through recent video.");
                final int[] rewindValues={5,10,15,30,60};
                segment("How far back",null,new String[]{"5 min","10 min","15 min","30 min","60 min"},idx(rewindValues,bufferMinutes()),
                    i->securityPrefs().edit().putInt("dvrRetentionMinutes",rewindValues[i]).apply());
                hint("Rewind video is muted and a few seconds behind live. It’s cleared when you leave the camera.");
                header("🧰","Fix video problems","If a camera’s HD video doesn’t play smoothly, VintLens hides HD for that camera for 30 days.");
                row(null,"Re-test HD video","Try HD again on every camera, for example after a Wi-Fi or camera update.","Re-test",()->{resetHdChecks();status.setText("HD will be tried again on every camera that has it.");});
                break;
            }
            case "Security":{
                String mode=pinMode();
                String[] modeIds={"convenience","balanced","strict"};
                String[] modeLabels={"Only for Settings","Remember me for a while","Every time"};
                String modeLabel=modeLabels[Math.max(0,Arrays.asList(modeIds).indexOf(mode))];
                header("🔑","Your PIN","Keeps other people in your home from seeing your cameras.");
                row(null,"Ask for my PIN","strict".equals(mode)?"Every time you open VintLens.":"convenience".equals(mode)?"Cameras open without a PIN; Settings still need it.":"Once every "+pinDurationLabel()+".",modeLabel,this::chooseMode);
                if("balanced".equals(mode))row(null,"Remember my PIN for",null,pinDurationLabel(),this::chooseDuration);
                toggleSecurity("Open alerts without a PIN","Lets you view a camera straight from an alert popup.","notification",true);
                toggleSecurity("Ask again after the TV wakes up",null,"sleep",false);
                toggle("Ask again after 5 minutes of no activity",null,"idleLock",false,this::resetIdle);
                if("strict".equals(mode))hint("Some options are fixed while your PIN is set to “Every time”.");
                header("🔒","Quick actions",null);
                act("Change PIN",this::showChangePin);
                act("Lock now",()->lock("Camera access locked."));
                break;
            }
            case "Notifications":{
                if(setupStep>0){renderNotificationSetup();break;}
                boolean setupDone=alerts.get("quickSetupDone",alerts.enabled());
                header("🔔",alerts.enabled()?"Notifications are on":"Notifications are off",alerts.enabled()?notificationSummary():"Turn them on to get alerts from your cameras on this TV.");
                Switch enabled=switchRow("Camera notifications",null,alerts.enabled());
                enabled.setOnCheckedChangeListener((v,on)->{
                    if(on&&!alerts.get("quickSetupDone",alerts.enabled())){v.setOnCheckedChangeListener(null);startNotificationSetup();return;}
                    alerts.put("enabled",on);focusKey="sw:Camera notifications";
                    if(on){requestNotificationPermission();AlertService.start(this);}else AlertService.stop(this);
                    showSettings();
                });
                act(setupDone?"Run quick setup again":"Set up notifications (4 quick steps)",this::startNotificationSetup);
                if(alerts.enabled()){
                    long snoozeUntil=alerts.snoozeUntil();
                    if(snoozeUntil>System.currentTimeMillis()){
                        act("Turn alerts back on now (snoozed until "+android.text.format.DateFormat.format("h:mm a",snoozeUntil)+")",()->{alerts.setSnoozeUntil(0L);status.setText("Alerts are back on.");focusKey=null;showSettings();});
                    }else{
                        hint("Snooze all alerts for:");
                        LinearLayout snoozeBar=toolbar();
                        tool(snoozeBar,"30 min",()->{alerts.setSnoozeUntil(System.currentTimeMillis()+30L*60000L);status.setText("Alerts snoozed for 30 minutes.");showSettings();});
                        tool(snoozeBar,"1 hour",()->{alerts.setSnoozeUntil(System.currentTimeMillis()+60L*60000L);status.setText("Alerts snoozed for 1 hour.");showSettings();});
                        tool(snoozeBar,"2 hours",()->{alerts.setSnoozeUntil(System.currentTimeMillis()+120L*60000L);status.setText("Alerts snoozed for 2 hours.");showSettings();});
                    }
                }
                more("Detailed settings",notificationAdvanced,()->notificationAdvanced=!notificationAdvanced);
                if(!notificationAdvanced){
                    hint("Quick setup covers the basics. Detailed settings has quiet hours, sounds, presets and recent alerts.");
                    break;
                }
                header("📋","What to alert me about","Pick a starting point, then fine-tune below.");
                final String[] presets={"Casual","Balanced","Security"};
                int preset=Arrays.asList(presets).indexOf(alerts.profile());
                segment("Quick preset",preset<0?"Custom — you’ve picked your own mix below.":null,new String[]{"Just the doorbell","Doorbell & people","Everything"},preset,i->alerts.applyProfile(presets[i]));
                row("📷","Cameras","Which cameras can send alerts.",null,this::chooseAlertCameras);
                toggle("Doorbell rings",null,"doorbell",true,this::showSettings);
                toggle("People spotted",null,"person",alerts.get("motion",false),this::showSettings);
                toggle("Someone hanging around",null,"linger",true,this::showSettings);
                toggle("Other movement","Cars, animals and anything else Vivint reports as motion.","motion",false,this::showSettings);
                header("🛡️","When to alert me","Based on your Vivint alarm mode.");
                toggle("Armed – Stay (you’re home)",null,"stay",true,null);
                toggle("Armed – Away",null,"away",true,null);
                toggle("Disarmed",null,"disarmed",false,null);
                header("🌙","Quiet time","Keep things calm when you don’t want to be disturbed.");
                toggle("Do not disturb","Silences all alerts until you turn this off.","dnd",false,null);
                Switch quiet=switchRow("Quiet hours every day","No alerts between the times you choose.",alerts.get("quietEnabled",false));
                LinearLayout schedule=new LinearLayout(this);schedule.setOrientation(LinearLayout.VERTICAL);root.addView(schedule,new LinearLayout.LayoutParams(-1,-2));
                LinearLayout notificationContent=root;root=schedule;
                row(null,"From",null,minuteLabel(alerts.quietStart()),()->chooseQuietTime(true));
                row(null,"Until",null,minuteLabel(alerts.quietEnd()),()->chooseQuietTime(false));
                toggle("Still alert me for urgent events","Like someone hanging around while you’re armed.","quietOverride",false,null);
                root=notificationContent;schedule.setVisibility(quiet.isChecked()?View.VISIBLE:View.GONE);
                quiet.setOnCheckedChangeListener((v,on)->{alerts.put("quietEnabled",on);schedule.setVisibility(on?View.VISIBLE:View.GONE);});
                header("🔊","Sound & speed",null);
                toggle("Play a sound",null,"chime",false,null);
                toggle("Faster alerts","Get camera updates the moment they happen when possible.","realtime",false,null);
                header("🗺️","Detection area","Choose which part of the picture smart detection watches. This doesn’t change your Vivint app.");
                row(null,"Detection area",null,DetectionZones.friendly(alerts.aiZoneFor(alerts.localMotionCamera(vault.sessionMarker()))),this::showZoneEditor);
                row(null,"More smart detection settings",null,null,()->openCategory("AI camera settings"));
                header("🗂️","History & popups",null);
                row(null,"Recent alerts",null,null,this::showAlertHistory);
                row(null,"Popup look & test",null,null,()->openCategory("Popups"));
                break;
            }
            case "AI camera settings":{
                final String camKey=alerts.localMotionCamera(vault.sessionMarker());
                final String camLabel=localMotionLabel();
                boolean detectionOn=alerts.localDetectionEnabled();
                header("✨",detectionOn?"Smart detection is on":"Smart detection is off",
                    "VintLens watches a camera right here on your TV and can tell people, vehicles and animals apart from shadows, bugs and swaying trees. Nothing is uploaded.");
                toggle("Use smart detection",detectionOn?"On — fast alerts from the camera you pick below.":"Off — you’ll only get the alerts the Vivint app sends.","localDetectionEnabled",true,this::showSettings);
                hint("These settings only affect VintLens on this TV. They don’t change anything in your Vivint app.");
                if(!detectionOn)break;
                row("📷","Camera to watch","Your TV watches one camera at a time. Indoor cameras work great.",camKey.isEmpty()?"None yet":camLabel,this::chooseLocalMotionCamera);
                if(camKey.isEmpty()){hint("Pick a camera above to get started.");break;}
                boolean ai="AI person".equals(alerts.localDetectionModeFor(camKey));

                header("🎛️",camLabel+" settings","Changes here only affect this camera.");
                section("What to look for");
                segment("Alert me about",ai?"Recognizes what’s actually there, so rain, shadows and bugs won’t set it off.":"Any change in the picture. Simpler, but expect more false alarms.",
                    new String[]{"Specific things","Any movement"},ai?0:1,i->alerts.setCamText("localDetectionMode",camKey,i==0?"AI person":"Basic motion"));
                if(ai){
                    camObjectToggle("🧍   People","aiDetectPerson",camKey,true);
                    camObjectToggle("🚗   Vehicles","aiDetectVehicle",camKey,false);
                    camObjectToggle("🐾   Animals","aiDetectAnimal",camKey,false);
                    row("🗺️","Detection area","Watch the whole picture, or pick squares to watch or ignore.",DetectionZones.friendly(alerts.aiZoneFor(camKey)),this::showZoneEditor);
                }

                section("How it alerts");
                final String[] sensValues={"Low","Normal","High","Very high"};
                segment("Sensitivity",ai?"Higher catches smaller or farther-away things, but may cause more false alarms.":"Higher reacts to smaller movements.",
                    new String[]{"Low","Normal","High","Highest"},Math.max(0,Arrays.asList(sensValues).indexOf(alerts.camText("localMotionSensitivity",camKey,"Normal"))),
                    i->alerts.setCamText("localMotionSensitivity",camKey,sensValues[i]));
                if(ai){
                    final String[] confirmValues={"Responsive","Balanced","Strict"};
                    String confirm=alerts.camText("aiConfirmMode",camKey,"Balanced");
                    segment("Double-check before alerting","Strict".equals(confirm)?"Waits until it’s seen clearly a few times in a row. Hardly ever fooled.":"Responsive".equals(confirm)?"Alerts the instant something is spotted.":"Confirms quickly to avoid one-off mistakes.",
                        new String[]{"Fastest","Balanced","Most careful"},Math.max(0,Arrays.asList(confirmValues).indexOf(confirm)),i->alerts.setCamText("aiConfirmMode",camKey,confirmValues[i]));
                    camToggle("Ignore things that never move","Stops alerts about things always in view, like a TV, a poster or a parked car.","aiIgnoreStatic",camKey,true);
                    camToggle("Improve night vision","Brightens dark night-vision video so people are easier to spot.","aiNight",camKey,false);
                }
                boolean always=alerts.localAlwaysAlertFor(camKey);
                segment("When to alert",always?"Any time, even when your alarm is off.":"Follows the alarm modes you picked under Notifications.",
                    new String[]{"Based on alarm","Always"},always?1:0,i->alerts.setCamBool("localAlwaysAlert",camKey,i==1));

                more("More options for this camera",aiMoreOpen,()->aiMoreOpen=!aiMoreOpen);
                if(aiMoreOpen){
                    if(ai){
                        VivintClient.Camera selectedCam=null;
                        for(VivintClient.Camera c:allCameras)if(c.key.equals(camKey)){selectedCam=c;break;}
                        boolean camHasHd=selectedCam==null||hdAvailable(selectedCam);
                        if(camHasHd){
                            segment("Video detail","High helps spot people farther away, but works the TV harder. Standard is best for older TVs.",
                                new String[]{"Standard","High"},"HD".equals(alerts.camText("aiQuality",camKey,"SD"))?1:0,i->alerts.setCamText("aiQuality",camKey,i==1?"HD":"SD"));
                        }else{
                            View sdOnly=row(null,"Video detail","This camera only offers standard video.","Standard",()->{});
                            sdOnly.setFocusable(false);sdOnly.setAlpha(0.55f);
                        }
                        segment("Part of the picture to check","Zooming into the center helps with small, far-away subjects on wide cameras.",
                            new String[]{"Whole picture","Zoom into center"},"Center zoom".equals(alerts.camText("aiFraming",camKey,"Full view"))?1:0,
                            i->alerts.setCamText("aiFraming",camKey,i==1?"Center zoom":"Full view"));
                        final int[] lingerValues={0,15,30,60};
                        segment("Someone hanging around","Send an extra, urgent alert if a person stays in view this long.",
                            new String[]{"Off","15s","30s","60s"},idx(lingerValues,alerts.cameraLingerSeconds(camKey)),i->alerts.setCamInt("aiLingerSeconds",camKey,lingerValues[i]));
                    }
                    int coolSec=alerts.cameraCooldownSeconds(camKey,ai);
                    final int[] coolValues={0,15,30,60,120,300};
                    segment("Wait between alerts",coolSec<=0?"Smart: alerts once per visit, then again only after they leave and someone new shows up.":"How long this camera stays quiet after it alerts you.",
                        new String[]{"Smart","15s","30s","1 min","2 min","5 min"},idx(coolValues,coolSec),i->alerts.setCamInt("aiCooldownSeconds",camKey,coolValues[i]));
                }
                act("▶   Test "+camLabel+" live",this::showLocalMotionTest);

                header("🔔","Alerts & schedule","How smart detection alerts look, and when it takes a break.");
                row("🪟","Popup shows","Shared with Vivint alerts. Change it under Alert popups.",previewLabel(alerts.previewMode()),()->openCategory("Popups"));
                Switch pause=switchRow("Pause every day at set times","Turns smart detection off during these hours.",alerts.get("localQuietEnabled",false));
                LinearLayout pauseSchedule=new LinearLayout(this);pauseSchedule.setOrientation(LinearLayout.VERTICAL);root.addView(pauseSchedule,new LinearLayout.LayoutParams(-1,-2));
                LinearLayout aiContent=root;root=pauseSchedule;
                row(null,"Pause at",null,minuteLabel(alerts.localQuietStart()),()->chooseLocalQuietTime(true));
                row(null,"Resume at",null,minuteLabel(alerts.localQuietEnd()),()->chooseLocalQuietTime(false));
                root=aiContent;pauseSchedule.setVisibility(pause.isChecked()?View.VISIBLE:View.GONE);
                pause.setOnCheckedChangeListener((v,on)->{alerts.put("localQuietEnabled",on);pauseSchedule.setVisibility(on?View.VISIBLE:View.GONE);});
                hint("Smart detection also follows your quiet hours, snooze and Do Not Disturb from Notifications.");

                more("Technical details",aiTechOpen,()->aiTechOpen=!aiTechOpen);
                if(aiTechOpen){
                    segment("Video capture method","Only switch to Compatibility if detection keeps stopping on its own.",
                        new String[]{"Real-time","Compatibility"},alerts.liveDetectionEngine()?0:1,i->alerts.setText("detectionEngine",i==0?"Live":"Buffered"));
                    row(null,"Show live engine details",null,null,this::showLiveEngineDiagnostics);
                }
                break;
            }
            case "Popups":{
                header("🪟","What the popup shows","Applies to every alert — from smart detection and from Vivint.");
                toggle("Show popups on top of other apps","Shows alerts over YouTube, Netflix and other apps. Off uses a regular Android notification.","overlay",false,()->{if(alerts.get("overlay",false)&&!Settings.canDrawOverlays(this))openOverlaySettings();});
                row(null,"Popup shows",null,previewLabel(alerts.previewMode()),this::choosePreviewMode);
                toggle("Hands-free popup","Closes by itself and doesn’t take over your remote. Off shows Dismiss and View live buttons.","passivePopup",false,null);
                header("📐","Where & how long",null);
                final String[] corners={"Top left","Top right","Bottom left","Bottom right"};
                segment("Corner",null,corners,Math.max(0,Arrays.asList(corners).indexOf(alerts.position())),i->alerts.setText("popupPosition",corners[i]));
                final String[] sizes={"Small","Medium","Large"};
                segment("Size",null,sizes,Math.max(0,Arrays.asList(sizes).indexOf(alerts.size())),i->alerts.setText("popupSize",sizes[i]));
                row(null,"Stay on screen for","Then the popup closes by itself.",durationLabel(alerts.durationSeconds()),this::choosePopupDuration);
                header("🧪","Try it out","See exactly what an alert will look like.");
                if(AlertTiming.TEXT.equals(alerts.previewMode())){
                    hint("Popups are set to show text only, so the test won’t include video.");
                    act("Show video instead",()->{alerts.previewMode(AlertTiming.RECORDING);focusKey=null;showSettings();});
                }
                if(allCameras.size()>1){
                    VivintClient.Camera picked=chosenTestCamera();
                    row(null,"Camera to use",null,picked!=null?picked.name:"None",this::chooseTestCamera);
                }
                act("Show a test popup",()->testNotification(false));
                act("Test in 15 seconds",()->testNotification(true));
                act("Close popup",()->AlertService.dismiss(this));
                hint("“Test in 15 seconds” gives you time to open another app, like YouTube, to see how the popup appears over it.");
                if(alerts.get("overlay",false)&&!Settings.canDrawOverlays(this))act("Allow popups over other apps",this::openOverlaySettings);
                break;
            }
            case "Diagnostics":{
                header("🛟","Something not working?","Send a report to the developer. It’s the fastest way to get help.");
                act("📋   Share a problem report",this::showSafeReport);
                hint("Includes details about VintLens and your TV. Camera names are replaced with numbers, and addresses, e-mails and sign-in info are removed.");
                header("📂","Your recordings",null);
                row(null,"Play saved Vivint clips","Open video clips you downloaded from the Vivint app.",null,this::showImportedRecordings);
                header("🔬","Behind the scenes","Live technical details. Mostly useful when the developer asks for them.");
                row(null,"Alerts","How quickly alerts are arriving and being shown.",null,this::showNotificationDiagnostics);
                row(null,"Smart detection","How fast the camera is being checked.",null,this::showLiveEngineDiagnostics);
                row(null,"Activity video playback","How recent Activity clips were found and loaded.",null,this::showClipDiagnostics);
                more("Expert tools",diagnosticsAdvanced,()->diagnosticsAdvanced=!diagnosticsAdvanced);
                if(diagnosticsAdvanced){
                    header("🧪","Popup fine-tuning","Leave these alone unless popups are slow, choppy or late.");
                    toggle("Safer popup video","Try this if popup video is black or glitchy.","softwarePreview",false,null);
                    toggle("Faster popup video start","Starts video sooner, but it may stutter a little.","fastPreviewBuffer",false,null);
                    final int[] pollValues={15,30,60};
                    segment("Backup check for new events",null,new String[]{"15s","30s","60s"},idx(pollValues,alerts.pollSeconds()),i->alerts.setText("pollSeconds",String.valueOf(pollValues[i])));
                    final int[] testValues={15,30,60,120,180,300};
                    segment("Test popup stays for",null,new String[]{"15s","30s","1 min","2 min","3 min","5 min"},idx(testValues,alerts.testDurationSeconds()),i->alerts.setText("testDuration",String.valueOf(testValues[i])));
                    row(null,"Popup permission","Open Android’s “Display over other apps” setting.",null,this::openOverlaySettings);
                    header("💾","Vivint recording checks","Reports about how your Vivint cameras store and share recordings.");
                    row(null,"Camera storage health",null,"Check",this::showRecordingDiagnostics);
                    row(null,"Smart Drive support",null,"Check",this::showRecordingStatus);
                    row(null,"Event recording support",null,"Check",this::showEventRecordingReport);
                    row(null,"Recording download test",null,"Check",this::showRecordingRetrievalReport);
                    toggle("Use this TV’s time zone for Activity times","Only turn on if times in Activity don’t match the Vivint app.","historyLocalTime",false,null);
                }
                break;
            }
            default:{
                long days=Math.max(1,(sessionUntil-System.currentTimeMillis()+86399999L)/86400000L);
                header("👤","Vivint sign-in","VintLens stays signed in to your Vivint account for 30 days at a time.");
                TextView expiry=text((days<=3?"⚠️  ":"")+"You’ll need to sign in again in "+days+" day"+(days==1?"":"s")+".",16,ACCENT);expiry.setPadding(dp(4),dp(8),0,0);root.addView(expiry);
                act("Sign in again now",this::showRenew);
                hint("Signing in again resets the 30 days. Your PIN, cameras and settings are kept. You’ll get a reminder during the last three days.");
                act("Sign out",this::confirmSignOut);
                header("⬆️","Updates",null);
                hint(updateDetail);
                Button checkUpdates=act(updateChecking?"Checking for updates…":"Check for updates",()->checkForUpdates(true));
                checkUpdates.setEnabled(!updateChecking);
                if(availableUpdate!=null)act("How to install VintLens "+availableUpdate,this::showUpdateDialog);
                header("ℹ️","About VintLens",null);
                renderAbout();
            }
        }
        View restore=focusKey!=null?content.findViewWithTag(focusKey):null;
        focusKey=null;
        if(setupFocus!=null){setupFocus.requestFocus();setupFocus=null;}
        else if(restore!=null&&restore.isFocusable())restore.requestFocus();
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
        TextView versionLine=text("VintLens for Android TV · Version "+(ver.isEmpty()?"0.59.3":ver),18,WHITE);versionLine.setPadding(dp(4),dp(8),0,0);root.addView(versionLine);
        section("Developer");
        root.addView(text("@1TickRob · Independent software developer\nA community project built for convenient viewing of authorized home cameras on Android TV.",15,MUTED));
        root.addView(text("X / Twitter: @1TickRob",14,ACCENT));
        section("Free & unofficial");
        root.addView(text("Provided free of charge. This independent project is not affiliated with, endorsed by, or supported by Vivint or its affiliates. Vivint and other third-party names belong to their respective owners. Use only accounts and cameras you are authorized to access, and follow applicable laws, privacy obligations and service terms.",14,MUTED));
        more("Privacy, legal & open-source notices",aboutLegalOpen,()->aboutLegalOpen=!aboutLegalOpen);
        if(!aboutLegalOpen)return;
        section("Safety & disclaimer");
        root.addView(text("Experimental software provided AS IS and AS AVAILABLE, without warranties, including fitness for a particular purpose, reliability, availability or noninfringement. To the extent permitted by law, the authors and contributors disclaim liability for losses arising from use or inability to use this software. Nothing excludes liability that cannot lawfully be excluded. Do not rely on this app for emergency response, alarm monitoring, or critical security decisions. Use the official Vivint app and monitoring service. Alerts, playback availability and compatibility are not guaranteed.",14,MUTED));
        section("Privacy");
        root.addView(text("Your account and compatible camera inventory are retrieved from Vivint. Account session tokens are stored locally using Android Keystore encryption. Your Vivint password is not persisted. Live video uses local network streams; this app has no developer-operated analytics or video upload service. Camera names and layout preferences remain on your device. Anyone with authorized TV access may view cameras according to your PIN settings. Sign out to remove the stored session.",14,MUTED));
        section("Open-source acknowledgments");
        root.addView(text("vivintpy (Nathan Spencer), MIT. LibVLC (VideoLAN and contributors), LGPL; individual modules may carry additional licenses. OkHttp (Square and contributors), Apache 2.0. All third-party license rights remain intact.",14,MUTED));
        act("Full license notices",this::showLicenses);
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
    String pinDurationLabel(){
        int hours=pinHours();return hours>=24&&hours%24==0?(hours/24)+" "+(hours==24?"day":"days"):hours+" "+(hours==1?"hour":"hours");
    }
    void chooseMode(){
        CharSequence[] labels=described(new String[]{"Only for Settings","Remember me for a while","Every time"},new String[]{
            "Open your cameras without a PIN. Settings are still protected.",
            "Enter your PIN once and VintLens remembers it for a while. Recommended.",
            "Most private. Asks each time you open VintLens."});
        String[] modes={"convenience","balanced","strict"};int selected=Arrays.asList(modes).indexOf(pinMode());
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("When should VintLens ask for your PIN?").setSingleChoiceItems(labels,selected,(dialog,index)->{
            if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime()){dialog.dismiss();return;}
            securityPrefs().edit().putString("mode",modes[index]).apply();dialog.dismiss();grantAfterPin(sessionUntil);showSettings();
        }).setNegativeButton("Cancel",null).show();
    }
    void chooseDuration(){
        int[] hours={1,12,24,168,720};String[] labels={"1 hour","12 hours","1 day","7 days","30 days"};
        int selected=-1;for(int i=0;i<hours.length;i++)if(hours[i]==pinHours())selected=i;
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("How long should VintLens remember your PIN?").setSingleChoiceItems(labels,selected,(dialog,index)->{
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
        String[] names=new String[modes.length];for(int i=0;i<modes.length;i++)names[i]=previewLabel(modes[i]);
        CharSequence[] labels=described(names,new String[]{
            "A photo of the moment, then the live camera.",
            "A short video of what just happened. Recommended.",
            "A single photo of the moment.",
            "Just the camera name and what happened."});
        int selected=Arrays.asList(modes).indexOf(alerts.previewMode());
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("What should the popup show?").setSingleChoiceItems(labels,selected,(d,i)->{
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
            status.setText("Turn on notifications and pick a camera for smart detection first.");return;
        }
        closeProtectedDialog();motionTestOpen=true;AlertService.start(this);
        LinearLayout panel=new LinearLayout(this);panel.setOrientation(LinearLayout.VERTICAL);panel.setPadding(dp(20),dp(12),dp(20),dp(12));
        ImageView sample=new ImageView(this);sample.setScaleType(ImageView.ScaleType.FIT_CENTER);sample.setContentDescription("What VintLens sees right now, with boxes around anything it recognizes");panel.addView(sample,new LinearLayout.LayoutParams(-1,dp(150)));
        TextView headline=text("Connecting to the camera…",17,ACCENT);headline.setTypeface(medium());headline.setPadding(0,dp(8),0,dp(4));panel.addView(headline,new LinearLayout.LayoutParams(-1,-2));
        ProgressBar meter=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);meter.setMax(100);meter.setProgressTintList(android.content.res.ColorStateList.valueOf(ACCENT));panel.addView(meter,new LinearLayout.LayoutParams(-1,dp(12)));
        TextView explain=text("Boxes show what VintLens recognizes. The bar shows how sure it is. No alerts are sent while this is open.",13,MUTED);explain.setPadding(0,dp(4),0,dp(6));panel.addView(explain,new LinearLayout.LayoutParams(-1,-2));
        TextView details=text("Starting…",14,WHITE);details.setVisibility(View.GONE);
        Button techToggle=makeButton("▸   Technical details",()->{});techToggle.setTextColor(ACCENT);techToggle.setGravity(Gravity.CENTER_VERTICAL|Gravity.START);
        techToggle.setOnClickListener(v->{boolean show=details.getVisibility()!=View.VISIBLE;details.setVisibility(show?View.VISIBLE:View.GONE);techToggle.setText((show?"▾":"▸")+"   Technical details");});
        panel.addView(techToggle,new LinearLayout.LayoutParams(-1,dp(40)));
        panel.addView(details,new LinearLayout.LayoutParams(-1,-2));
        ScrollView scroll=new ScrollView(this);scroll.addView(panel);
        android.app.AlertDialog dialog=new android.app.AlertDialog.Builder(this).setTitle("Live test · "+localMotionLabel()).setView(scroll).setPositiveButton("Close",null).create();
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
            int seen=d.getInt("personCount",0);
            headline.setText(frames==0?"Waiting for the first picture…"
                :ai?(seen>0?"✅  Spotted "+seen+" thing"+(seen==1?"":"s")+" right now":"Nothing detected right now. Walk in front of the camera to try it.")
                :(score>0?"Movement: "+score+"%":"No movement right now"));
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
        String[] names=new String[list.size()+1];names[0]="None";int selected=0;
        String key=alerts.localMotionCamera(vault.sessionMarker());
        for(int i=0;i<list.size();i++){names[i+1]=list.get(i).name;if(list.get(i).key.equals(key))selected=i+1;}
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Which camera should smart detection watch?")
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
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Which cameras can send alerts?")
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
        TextView help=text("Use the arrows to move the yellow square and press OK to pick or un-pick a square. Press Down from the bottom row to reach the buttons.",13,MUTED);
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
                    canvas.drawText(camKey.isEmpty()?"Pick a camera for smart detection first to see its picture":"Waiting for the camera picture… (you can pick squares now)",w/2f,h/2f,pText);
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
            modeBtn.setText(inc?"Squares: watch only (green)":"Squares: ignore (red)");
            summaryView.setText(count==0?"Watching the whole picture (no squares picked)":(inc?"Only watching ":"Ignoring ")+count+(count==1?" square":" squares"));
        };
        modeBtn.setOnClickListener(v->{mode[0]="include".equals(mode[0])?"exclude":"include";refreshSummary[0].run();gridView.invalidate();});
        Button topBtn=makeButton("Ignore top strip",()->{
            mode[0]="exclude";
            for(int r=0;r<DetectionZones.ROWS;r++)for(int c=0;c<DetectionZones.COLS;c++)grid[r][c]=(r==0);
            refreshSummary[0].run();gridView.invalidate();
        });
        Button clearBtn=makeButton("Whole picture",()->{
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
            .setTitle("Detection area · "+(camKey.isEmpty()?"Default":camName))
            .setView(scroll)
            .setPositiveButton("Save",(d,w)->{
                if("settings".equals(screen)&&settingsUntil>SystemClock.elapsedRealtime()){
                    String serialized=DetectionZones.serialize(mode[0],DetectionZones.fromGrid(grid));
                    alerts.setAiZoneFor(camKey,serialized);
                    status.setText("Detection area saved: "+DetectionZones.friendly(serialized));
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
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Recent alerts")
            .setView(scroll).setPositiveButton("Close",null).setNeutralButton("Refresh",(d,w)->showAlertHistory()).show();
    }
    String durationLabel(int seconds){return seconds<60?seconds+" seconds":seconds==60?"1 minute":(seconds/60)+" minutes";}
    void choosePopupDuration(){
        if(!"settings".equals(screen)||settingsUntil<=SystemClock.elapsedRealtime())return;
        int[] values={15,30,60,120,180,300};
        String[] labels=new String[values.length];
        int selected=0;
        for(int i=0;i<values.length;i++){labels[i]=durationLabel(values[i]);if(values[i]==alerts.durationSeconds())selected=i;}
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("How long should popups stay?")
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
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Camera to use for the test")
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

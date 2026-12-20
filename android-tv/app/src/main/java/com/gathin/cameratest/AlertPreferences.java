package com.gathin.cameratest;

import android.content.Context;
import android.content.SharedPreferences;

final class AlertPreferences {
    final SharedPreferences prefs;
    AlertPreferences(Context c){
        PrefsMigration.run(c);
        prefs=c.getApplicationContext().getSharedPreferences("security_alert_options",Context.MODE_PRIVATE);
        synchronized(AlertPreferences.class){
            if(!prefs.getBoolean("manualPopupMigration23",false))
                prefs.edit().putBoolean("manualPopupMigration23",true).putBoolean("autoView",false).putBoolean("passivePopup",false).apply();
        }
    }
    boolean get(String key,boolean fallback){return prefs.getBoolean(key,fallback);}
    void put(String key,boolean value){SharedPreferences.Editor e=prefs.edit().putBoolean(key,value);if("doorbell".equals(key)||"linger".equals(key)||"person".equals(key)||"motion".equals(key))e.putString("profile","Custom");e.apply();}
    boolean enabled(){return get("enabled",false);}
    int durationSeconds(){return AlertWindow.durationSeconds(prefs.getInt("popupDuration",AlertWindow.DEFAULT_SECONDS));}
    long durationMs(){return durationSeconds()*1000L;}
    int testDurationSeconds(){try{return AlertWindow.durationSeconds(Integer.parseInt(prefs.getString("testDuration","60")));}catch(RuntimeException e){return 60;}}
    int durationFor(boolean test){return test?testDurationSeconds():durationSeconds();}
    void durationSeconds(int value){prefs.edit().putInt("popupDuration",AlertWindow.durationSeconds(value)).apply();}
    int autoViewDelaySeconds(){
        try{int seconds=Integer.parseInt(prefs.getString("autoViewDelay","15"));return seconds==5||seconds==10||seconds==15||seconds==30?seconds:15;}
        catch(RuntimeException ignored){return 15;}
    }
    boolean softwarePreview(){return get("softwarePreview",false);}
    boolean fastPreviewBuffer(){return get("fastPreviewBuffer",false);}
    boolean realtime(){return get("realtime",false);}
    int pollSeconds(){return AlertTiming.pollSeconds(prefs.getString("pollSeconds",null));}
    String previewMode(){return AlertTiming.previewMode(prefs.getString("previewMode",null),get("livePreview",false));}
    boolean previewEnabled(){return AlertTiming.hasVideo(previewMode());}
    boolean preferRecording(){return AlertTiming.prefersRecording(previewMode());}
    void previewMode(String value){String mode=AlertTiming.previewMode(value,get("livePreview",false));prefs.edit().putString("previewMode",mode).putBoolean("livePreview",AlertTiming.hasVideo(mode)).apply();}
    String position(){return prefs.getString("popupPosition","Top right");}
    String size(){return prefs.getString("popupSize","Medium");}
    String profile(){return prefs.getString("profile","Custom");}
    int quietStart(){return prefs.getInt("quietStart",22*60);}
    int quietEnd(){return prefs.getInt("quietEnd",7*60);}
    void setText(String key,String value){prefs.edit().putString(key,value).apply();}
    void setMinute(String key,int minute){prefs.edit().putInt(key,minute).apply();}
    void applyProfile(String name){
        boolean casual="Casual".equals(name),security="Security".equals(name);
        prefs.edit().putString("profile",name).putBoolean("doorbell",true)
            .putBoolean("linger",!casual).putBoolean("person",!casual).putBoolean("motion",security).apply();
    }
    boolean cameraEnabled(String panel,String name){return get(AlertExtras.cameraKey(panel,name),true);}
    boolean quietNow(){
        java.util.Calendar c=java.util.Calendar.getInstance();
        return get("quietEnabled",false)&&AlertExtras.quiet(c.get(java.util.Calendar.HOUR_OF_DAY)*60+c.get(java.util.Calendar.MINUTE),quietStart(),quietEnd());
    }
    long snoozeUntil(){long u=prefs.getLong("snoozeUntil",0L);return u>System.currentTimeMillis()?u:0L;}
    boolean snoozedNow(){return snoozeUntil()>System.currentTimeMillis();}
    void setSnoozeUntil(long until){prefs.edit().putLong("snoozeUntil",until>System.currentTimeMillis()?until:0L).apply();}
    long cameraSnoozeUntil(String cameraKey){
        if(cameraKey==null||cameraKey.isEmpty())return 0L;
        long u=prefs.getLong("snoozeCam:"+cameraKey,0L);
        return u>System.currentTimeMillis()?u:0L;
    }
    boolean cameraSnoozedNow(String cameraKey){return cameraSnoozeUntil(cameraKey)>System.currentTimeMillis();}
    void setCameraSnoozeUntil(String cameraKey,long until){
        if(cameraKey==null||cameraKey.isEmpty())return;
        prefs.edit().putLong("snoozeCam:"+cameraKey,until>System.currentTimeMillis()?until:0L).apply();
    }
    boolean localDetectionEnabled(){return get("localDetectionEnabled",true);}
    int localQuietStart(){return prefs.getInt("localQuietStart",22*60);}
    int localQuietEnd(){return prefs.getInt("localQuietEnd",7*60);}
    boolean localQuietNow(){
        java.util.Calendar c=java.util.Calendar.getInstance();
        return get("localQuietEnabled",false)&&AlertExtras.quiet(c.get(java.util.Calendar.HOUR_OF_DAY)*60+c.get(java.util.Calendar.MINUTE),localQuietStart(),localQuietEnd());
    }
    boolean liveDetectionEngine(){return "Live".equals(prefs.getString("detectionEngine","Buffered"));}
    String localPreviewMode(){
        String mode=previewMode();
        if(AlertTiming.RECORDING.equals(mode))return "Recorded video";
        if(AlertTiming.SNAPSHOT.equals(mode))return "Snapshot";
        if(AlertTiming.TEXT.equals(mode))return "Text only";
        return "Snapshot + Live video";
    }
    String aiZoneFor(String cameraKey){
        if(cameraKey!=null&&!cameraKey.isEmpty()){
            String custom=prefs.getString("aiZone:"+cameraKey,null);
            if(custom!=null&&!custom.isEmpty())return custom;
        }
        return prefs.getString("aiZone","Full frame");
    }
    void setAiZoneFor(String cameraKey,String value){
        if(cameraKey!=null&&!cameraKey.isEmpty())prefs.edit().putString("aiZone:"+cameraKey,value).apply();
        else prefs.edit().putString("aiZone",value).apply();
    }
    String localDetectionMode(){return "AI person".equals(prefs.getString("localDetectionMode","Basic motion"))?"AI person":"Basic motion";}
    boolean camBool(String base,String cameraKey,boolean fallback){
        if(cameraKey!=null&&!cameraKey.isEmpty()&&prefs.contains(base+":"+cameraKey))return prefs.getBoolean(base+":"+cameraKey,fallback);
        return prefs.getBoolean(base,fallback);
    }
    String camText(String base,String cameraKey,String fallback){
        if(cameraKey!=null&&!cameraKey.isEmpty()&&prefs.contains(base+":"+cameraKey))return prefs.getString(base+":"+cameraKey,fallback);
        return prefs.getString(base,fallback);
    }
    void setCamBool(String base,String cameraKey,boolean value){
        prefs.edit().putBoolean(cameraKey!=null&&!cameraKey.isEmpty()?base+":"+cameraKey:base,value).apply();
    }
    void setCamText(String base,String cameraKey,String value){
        prefs.edit().putString(cameraKey!=null&&!cameraKey.isEmpty()?base+":"+cameraKey:base,value).apply();
    }
    int camInt(String base,String cameraKey,int fallback){
        if(cameraKey!=null&&!cameraKey.isEmpty()&&prefs.contains(base+":"+cameraKey))return prefs.getInt(base+":"+cameraKey,fallback);
        return prefs.getInt(base,fallback);
    }
    void setCamInt(String base,String cameraKey,int value){
        prefs.edit().putInt(cameraKey!=null&&!cameraKey.isEmpty()?base+":"+cameraKey:base,value).apply();
    }
    int cameraCooldownSeconds(String cameraKey,boolean personMode){
        int def=personMode?0:60;
        int v=camInt("aiCooldownSeconds",cameraKey,def);
        return v==0||v==15||v==30||v==60||v==120||v==300?v:def;
    }
    int cameraLingerSeconds(String cameraKey){
        int v=camInt("aiLingerSeconds",cameraKey,0);
        return v==0||v==15||v==30||v==60?v:0;
    }
    String localDetectionModeFor(String cameraKey){
        return "AI person".equals(camText("localDetectionMode",cameraKey,"Basic motion"))?"AI person":"Basic motion";
    }
    boolean localAlwaysAlertFor(String cameraKey){return camBool("localAlwaysAlert",cameraKey,false);}
    static boolean isLocalMotion(VivintClient.Alert a){return a!=null&&a.key.contains(":local-motion:");}
    String localMotionCamera(String session){
        return session!=null&&!session.isEmpty()&&AlertExtras.hash(session).equals(prefs.getString("localMotionSession",""))?prefs.getString("localMotionCamera",""):"";
    }
    void setLocalMotionCamera(String key,String session){prefs.edit().putString("localMotionCamera",key).putString("localMotionSession",AlertExtras.hash(session)).apply();}
    boolean localMotionMatches(VivintClient.Alert a,String session){
        String selected=localMotionCamera(session);
        return localDetectionEnabled()&&!localQuietNow()&&isLocalMotion(a)&&!selected.isEmpty()&&a.key.startsWith(selected+":local-motion:")&&matches(a);
    }
    boolean localAlwaysAlert(){return get("localAlwaysAlert",false);}
    boolean matches(VivintClient.Alert a){
        if(get("dnd",false)||snoozedNow()||!cameraEnabled(AlertExtras.panel(a.key),a.camera))return false;
        if(quietNow()&&!(get("quietOverride",false)&&AlertWindow.priority(a.kind,a.arm)==4))return false;
        boolean local=isLocalMotion(a);
        int localIdx=local?a.key.indexOf(":local-motion:"):-1;
        String camKey=localIdx>0?a.key.substring(0,localIdx):(a.history!=null?a.history.panel+":"+a.history.device:"");
        if(!camKey.isEmpty()&&cameraSnoozedNow(camKey))return false;
        boolean always=local&&localAlwaysAlertFor(camKey);
        return SecurityPolicy.permitted(a.kind,a.arm,always||get("stay",true),always||get("away",true),always||get("disarmed",false),
            get("linger",true),get("doorbell",true),local||get("motion",false),local||get("person",get("motion",false)));
    }
}

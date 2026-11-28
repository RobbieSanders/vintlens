package com.gathin.cameratest;

import java.util.Locale;

final class SecurityPolicy {
    static final long SESSION_MS=30L*24*60*60*1000;
    static final long IDLE_MS=5L*60*1000;
    static final long LOCKOUT_MS=5L*60*1000;
    static boolean valid(long issued,long lastSeen,long now){
        return issued>0 && now>=issued && now>=lastSeen-300000L && now-issued<SESSION_MS;
    }
    static long rememberedUntil(long verified,long sessionEnd,long now,String mode,int hours,boolean locked){
        if(locked||now>=sessionEnd||"strict".equals(mode))return 0;
        if("convenience".equals(mode))return sessionEnd;
        if(!"balanced".equals(mode)||verified<=0||verified>now||hours<1||hours>720)return 0;
        long until=Math.min(sessionEnd,verified+hours*3600000L);
        return until>now?until:0;
    }
    static String arm(int code){
        switch(code){case 3:case 5:return "Armed Stay";case 4:case 6:return "Armed Away";case 0:return "Disarmed";default:return "Unknown";}
    }
    static String kind(String icon,String message){
        String text=(icon+" "+message).toLowerCase(Locale.ROOT).replace('_',' ').replace('-',' ');
        if(text.contains("lingering")||text.contains("loitering")||text.contains("person linger")||text.contains("person loiter"))return "Person lingering";
        if(text.contains("doorbell pressed")||text.contains("doorbell rang")||text.contains("doorbell ring")||text.contains("doorbell press")||text.contains("doorbell button pressed")||text.contains("doorbell button press"))return "Doorbell pressed";
        if(text.contains("person seen")||text.contains("person detected")||text.contains("person detection"))return "Person seen";
        if(text.contains("motion detected")||text.contains("camera motion")||text.contains("motion seen"))return "Motion detected";
        return null;
    }
    static boolean permitted(String kind,String arm,boolean stay,boolean away,boolean disarmed,boolean lingering,boolean doorbell,boolean motion){
        return permitted(kind,arm,stay,away,disarmed,lingering,doorbell,motion,motion);
    }
    static boolean permitted(String kind,String arm,boolean stay,boolean away,boolean disarmed,boolean lingering,boolean doorbell,boolean motion,boolean person){
        boolean allowed="Armed Stay".equals(arm)?stay:"Armed Away".equals(arm)?away:"Disarmed".equals(arm)&&disarmed;
        return allowed&&("Person lingering".equals(kind)?lingering:"Doorbell pressed".equals(kind)?doorbell:"Person seen".equals(kind)?person:"Motion detected".equals(kind)&&motion);
    }
}

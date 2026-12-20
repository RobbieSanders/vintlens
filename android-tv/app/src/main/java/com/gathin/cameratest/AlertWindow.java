package com.gathin.cameratest;

final class AlertWindow {
    static final int DEFAULT_SECONDS=180;
    private long until;
    private String highestKind;
    private String highestPanel;
    private String highestArm;

    static int priority(String kind,String arm){
        if("Disarmed".equals(arm)){
            if("Doorbell pressed".equals(kind))return 4;
            if("Person lingering".equals(kind))return 3;
            if("Person seen".equals(kind))return 2;
            if("Vehicle seen".equals(kind)||"Animal seen".equals(kind))return 1;
        }else if("Armed Stay".equals(arm)){
            if("Person lingering".equals(kind))return 4;
            if("Doorbell pressed".equals(kind))return 3;
            if("Person seen".equals(kind)||"Vehicle seen".equals(kind)||"Animal seen".equals(kind))return 2;
        }else if("Armed Away".equals(arm)){
            if("Person lingering".equals(kind))return 4;
            if("Person seen".equals(kind))return 3;
            if("Doorbell pressed".equals(kind)||"Vehicle seen".equals(kind)||"Animal seen".equals(kind))return 2;
        }else return 0;
        if("Motion detected".equals(kind))return 1;
        return 0;
    }
    static int durationSeconds(int seconds){
        switch(seconds){
            case 15: case 30: case 60: case 120: case 180: case 300: return seconds;
            default: return DEFAULT_SECONDS;
        }
    }
    static boolean prefer(String candidate,String candidateArm,long candidateTime,String previous,String previousArm,long previousTime){
        int a=priority(candidate,candidateArm),b=priority(previous,previousArm);
        return a>0&&(a>b||(a==b&&candidateTime>=previousTime));
    }
    boolean allows(String kind,String arm,String panel,long now){
        int p=priority(kind,arm);
        if(p==0)return false;
        if(now>=until)return true;
        if(kind.equals(highestKind))return false;
        String comparisonArm=panel!=null&&panel.equals(highestPanel)?arm:highestArm;
        return p>priority(highestKind,comparisonArm);
    }
    void delivered(String kind,String arm,String panel,long now,long durationMs){
        highestKind=kind;
        highestArm=arm;
        highestPanel=panel;
        until=now+durationMs;
    }
    void clear(){
        until=0;
        highestKind=null;
        highestPanel=null;
        highestArm=null;
    }
    long remaining(long now){return Math.max(0,until-now);}
}

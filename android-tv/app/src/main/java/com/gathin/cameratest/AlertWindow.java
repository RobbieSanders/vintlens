package com.gathin.cameratest;

final class AlertWindow {
    static final int DEFAULT_SECONDS=180;
    private long until;
    private int highest;

    static int priority(String kind){
        if("Doorbell pressed".equals(kind))return 4;
        if("Person lingering".equals(kind))return 3;
        if("Person seen".equals(kind))return 2;
        if("Motion detected".equals(kind))return 1;
        return 0;
    }
    static int durationSeconds(int seconds){
        switch(seconds){
            case 15: case 30: case 60: case 120: case 180: case 300: return seconds;
            default: return DEFAULT_SECONDS;
        }
    }
    static boolean prefer(String candidate,long candidateTime,String previous,long previousTime){
        int a=priority(candidate),b=priority(previous);
        return a>0&&(a>b||(a==b&&candidateTime>=previousTime));
    }
    boolean allows(String kind,long now){
        int p=priority(kind);
        return p>0&&(now>=until||p>highest);
    }
    void delivered(String kind,long now,long durationMs){
        highest=priority(kind);
        until=now+durationMs;
    }
    long remaining(long now){return Math.max(0,until-now);}
}

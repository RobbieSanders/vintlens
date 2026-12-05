package com.gathin.cameratest;

final class PersonPresence {
    private boolean present;
    private long absentSince=-1;
    private int absentFrames;
    boolean observe(boolean person,long now){
        if(person){
            boolean entered=!present;present=true;absentSince=-1;absentFrames=0;return entered;
        }
        if(!present)return false;
        if(absentSince<0)absentSince=now;
        absentFrames++;
        if(absentFrames>=3&&now-absentSince>=8000){present=false;absentSince=-1;absentFrames=0;}
        return false;
    }
    boolean isPresent(){return present;}
    void pause(){absentSince=-1;absentFrames=0;}
    void reset(){present=false;pause();}
}

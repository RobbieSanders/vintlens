package com.gathin.cameratest;

final class PersonPresence {
    private boolean present;
    private long presentSince=-1;
    private boolean lingerFired;
    private long absentSince=-1;
    private int absentFrames;
    boolean observe(boolean person,long now){
        if(person){
            boolean entered=!present;
            if(entered){presentSince=now;lingerFired=false;}
            present=true;absentSince=-1;absentFrames=0;return entered;
        }
        if(!present)return false;
        if(absentSince<0)absentSince=now;
        absentFrames++;
        if(absentFrames>=3&&now-absentSince>=8000){present=false;presentSince=-1;lingerFired=false;absentSince=-1;absentFrames=0;}
        return false;
    }
    boolean checkLingering(long now,long lingerMs){
        if(!present||lingerFired||lingerMs<=0||presentSince<0)return false;
        if(now-presentSince>=lingerMs){lingerFired=true;return true;}
        return false;
    }
    boolean isPresent(){return present;}
    void pause(){absentSince=-1;absentFrames=0;}
    void reset(){present=false;presentSince=-1;lingerFired=false;pause();}
}

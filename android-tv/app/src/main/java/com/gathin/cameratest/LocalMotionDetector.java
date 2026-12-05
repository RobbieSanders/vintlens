package com.gathin.cameratest;
final class LocalMotionDetector {
    private byte[] previous;
    private int consecutive;
    void reset(){previous=null;consecutive=0;}
    boolean update(byte[] frame,int percent){
        if(frame==null||frame.length==0){reset();return false;}
        if(previous==null||previous.length!=frame.length){previous=frame.clone();consecutive=0;return false;}
        long total=0;for(int i=0;i<frame.length;i++)total+=(frame[i]&255)-(previous[i]&255);
        double shift=(double)total/frame.length;
        int changed=0;
        for(int i=0;i<frame.length;i++)if(Math.abs((frame[i]&255)-(previous[i]&255)-shift)>=25)changed++;
        previous=frame.clone();
        if(changed*100L>=Math.max(1,percent)*(long)frame.length)consecutive++;else consecutive=0;
        return consecutive>=2;
    }
}

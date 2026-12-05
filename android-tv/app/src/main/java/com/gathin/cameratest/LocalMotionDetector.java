package com.gathin.cameratest;
final class LocalMotionDetector {
    private byte[] previous;
    private int score;
    int score(){return score;}
    void reset(){previous=null;score=0;}
    boolean update(byte[] frame,int percent){
        score=0;
        if(frame==null||frame.length==0){reset();return false;}
        if(previous==null||previous.length!=frame.length){previous=frame.clone();return false;}
        int[] histogram=new int[511];
        for(int i=0;i<frame.length;i++)histogram[(frame[i]&255)-(previous[i]&255)+255]++;
        int count=0,median=0;for(int i=0;i<histogram.length;i++){count+=histogram[i];if(count>frame.length/2){median=i-255;break;}}
        int changed=0;for(int i=0;i<frame.length;i++)if(Math.abs((frame[i]&255)-(previous[i]&255)-median)>=20)changed++;
        previous=frame.clone();score=(int)(changed*100L/frame.length);
        return changed*100L>=Math.max(1,percent)*(long)frame.length;
    }
}

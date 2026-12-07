package com.gathin.cameratest;

/** Synchronizes the motion worker's delivery with the main-thread preview lifecycle. */
final class LocalClipHandoff {
    private String delivery="",request="";
    private boolean resultPosted;
    synchronized boolean beginDelivery(String key){
        if(key==null||key.isEmpty()||!delivery.isEmpty())return false;
        delivery=key;return true;
    }
    synchronized boolean deliveryPending(){return !delivery.isEmpty();}
    synchronized void finishDelivery(String key){if(delivery.equals(key))delivery="";}
    synchronized boolean request(String key){
        if(key==null||key.isEmpty()||!key.equals(delivery))return false;
        request=key;resultPosted=false;return true;
    }
    synchronized boolean requested(String key){return key!=null&&!request.isEmpty()&&request.equals(key);}
    synchronized boolean canPoll(String key){return requested(key)&&!resultPosted;}
    synchronized boolean markResult(String key){if(!canPoll(key))return false;resultPosted=true;return true;}
    synchronized boolean complete(String key){if(!requested(key))return false;cancelRequest();return true;}
    synchronized void cancelRequest(){request="";resultPosted=false;}
}

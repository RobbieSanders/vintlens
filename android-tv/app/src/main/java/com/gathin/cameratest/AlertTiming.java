package com.gathin.cameratest;

final class AlertTiming {
    static final int DEFAULT_POLL_SECONDS=15;
    static final String LIVE="Live camera", RECORDING="Prefer recording (snapshot/live fallback)", SNAPSHOT="Event snapshot", TEXT="Text only";
    private AlertTiming(){}
    static int pollSeconds(String value){
        try{
            int seconds=Integer.parseInt(value);
            return seconds==15||seconds==30||seconds==60?seconds:DEFAULT_POLL_SECONDS;
        }catch(RuntimeException ignored){return DEFAULT_POLL_SECONDS;}
    }
    static boolean due(long lastFinished,long now,int seconds){
        return lastFinished<0||now-lastFinished>=seconds*1000L;
    }
    static long backoffMs(int failures){
        return Math.min(900000L,60000L*(1L<<Math.max(1,Math.min(5,failures))));
    }
    static String previewMode(String saved,boolean previouslyEnabled){
        if("Prefer recording (live fallback)".equals(saved))return RECORDING;
        if(LIVE.equals(saved)||RECORDING.equals(saved)||SNAPSHOT.equals(saved)||TEXT.equals(saved))return saved;
        return previouslyEnabled?LIVE:TEXT;
    }
    static boolean hasVideo(String mode){return LIVE.equals(mode)||RECORDING.equals(mode)||SNAPSHOT.equals(mode);}
    static boolean prefersRecording(String mode){return RECORDING.equals(mode);}
    static boolean rateLimited(Exception error){
        String message=error.getMessage();
        if(message==null)return false;
        String lower=message.toLowerCase(java.util.Locale.ROOT);
        return lower.contains("http 429")||lower.contains("rate limited");
    }
}

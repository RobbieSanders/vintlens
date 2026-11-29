package com.gathin.cameratest;
import java.io.*;
import java.net.*;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

final class RecordingLoader {
    private RecordingLoader(){}
    static boolean retryable(Exception error){
        for(Throwable e=error;e!=null;e=e.getCause()){
            if(e instanceof javax.net.ssl.SSLException||e instanceof InterruptedException)return false;
            String m=e.getMessage()==null?"":e.getMessage();
            if(m.matches(".*HTTP (401|403|404|429)([^0-9].*)?")||m.matches(".*gRPC: (UNAUTHENTICATED|PERMISSION_DENIED|RESOURCE_EXHAUSTED|INVALID_ARGUMENT|NOT_FOUND).*"))return false;
            if(e instanceof SocketTimeoutException||e instanceof SocketException||e instanceof EOFException||e instanceof UnknownHostException)return true;
            if(m.matches(".*HTTP (500|502|503|504)([^0-9].*)?")||m.matches(".*gRPC: (UNAVAILABLE|DEADLINE_EXCEEDED|ABORTED).*"))return true;
            if(e instanceof IOException&&(m.isEmpty()||m.toLowerCase(java.util.Locale.ROOT).contains("unexpected end of stream")))return true;
        }
        return false;
    }
    static String safeError(Exception e){
        String s=e.getMessage();
        if(s!=null&&(s.matches("Clip gRPC: [A-Z_]+")||s.matches("Clip HTTP [0-9]{3} \\(no redirect or credential forwarding\\)")||
            java.util.Arrays.asList("Camera authorization or privacy check failed","History identifier unavailable","Clip service returned no URL","Clip service returned unsupported URL","Legacy clip service returned no supported URL","Response is not MP4 media","Response is not a recognized MP4 file","Clip unavailable or too large","Vivint session unavailable","Playback canceled").contains(s)))return s;
        if(retryable(e))return "Temporary network or recording service error";
        return "Recording request failed ("+e.getClass().getSimpleName()+")";
    }
    static android.graphics.Bitmap thumbnail(VivintClient.History event,BooleanSupplier allowed)throws Exception{return thumbnail(event,allowed,false);}
    static android.graphics.Bitmap thumbnail(VivintClient.History event,BooleanSupplier allowed,boolean compact)throws Exception{
        for(int attempt=0;attempt<2;attempt++){
            if(!allowed.getAsBoolean())throw new IOException("Thumbnail canceled");
            try{return EventClip.thumbnail(event.storageProvider,event.thumbnail,allowed,compact?480:1280,compact?270:720);}
            catch(IOException e){if(attempt!=0||!retryable(e)||!allowed.getAsBoolean())throw e;Thread.sleep(400);}
        }
        throw new IOException("Thumbnail unavailable");
    }
    static String link(SessionVault vault,VivintClient.History event,BooleanSupplier allowed,Consumer<String> status,Consumer<String> timing)throws Exception{
        String session=vault.sessionMarker();
        if(session.isEmpty())throw new IOException("Vivint session unavailable");
        for(int attempt=0;attempt<2;attempt++){
            if(!allowed.getAsBoolean()||!session.equals(vault.sessionMarker())||Thread.currentThread().isInterrupted())throw new IOException("Playback canceled");
            try{
                long began=android.os.SystemClock.elapsedRealtime();
                status.accept(attempt==0?"Connecting to recording…":"Retrying connection…");
                String url=vault.use(c->c.resolveHistoryClip(event,timing));
                timing.accept("Link total (including session queue): "+(android.os.SystemClock.elapsedRealtime()-began)+" ms");
                if(!allowed.getAsBoolean()||!session.equals(vault.sessionMarker()))throw new IOException("Playback canceled");
                return url;
            }catch(Exception e){
                if(attempt!=0||!retryable(e)||!allowed.getAsBoolean()||!session.equals(vault.sessionMarker()))throw e;
                timing.accept("Retry: "+safeError(e));Thread.sleep(750);
            }
        }
        throw new IOException("Recording request failed");
    }
    static File load(SessionVault vault,VivintClient.History event,File directory,BooleanSupplier allowed,Consumer<String> status,Consumer<String> timing)throws Exception{
        String session=vault.sessionMarker();
        if(session.isEmpty())throw new IOException("Vivint session unavailable");
        BooleanSupplier valid=()->allowed.getAsBoolean()&&session.equals(vault.sessionMarker())&&!Thread.currentThread().isInterrupted();
        for(int attempt=0;attempt<2;attempt++){
            if(!valid.getAsBoolean())throw new IOException("Playback canceled");
            try{
                long start=android.os.SystemClock.elapsedRealtime();
                status.accept(attempt==0?"Requesting authorized recording…":"Retrying recording (2 of 2)…");
                String url=vault.use(c->c.resolveHistoryClip(event,timing));
                long linked=android.os.SystemClock.elapsedRealtime();
                timing.accept("Link total (including session queue): "+(linked-start)+" ms");
                if(!valid.getAsBoolean())throw new IOException("Playback canceled");
                status.accept("Loading recorded video…");
                File result=EventClip.download(url,directory,valid);
                timing.accept("Video download: "+(android.os.SystemClock.elapsedRealtime()-linked)+" ms");
                return result;
            }catch(Exception e){
                if(attempt!=0||!retryable(e)||!valid.getAsBoolean())throw e;
                timing.accept("Retry: "+safeError(e));
                status.accept("Temporary connection issue. Retrying…");
                Thread.sleep(750);
            }
        }
        throw new IOException("Recording request failed");
    }
}

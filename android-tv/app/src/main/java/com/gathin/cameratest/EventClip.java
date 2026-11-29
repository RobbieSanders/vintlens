package com.gathin.cameratest;

import java.io.*;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import okhttp3.*;
import org.json.JSONObject;

final class EventClip {
    private static final long MAX_BYTES=50L*1024*1024;
    private static final OkHttpClient HTTP=new OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).connectTimeout(10,TimeUnit.SECONDS).readTimeout(15,TimeUnit.SECONDS)
        .callTimeout(45,TimeUnit.SECONDS).build();
    static String value(JSONObject event,String field){Object v=event.opt(field);return v instanceof String?((String)v).trim():"";}
    static HttpUrl trusted(String value){
        if(value==null||value.length()>8192)return null;
        HttpUrl u=HttpUrl.parse(value);
        if(u==null||!u.isHttps()||u.port()!=443||!u.username().isEmpty()||!u.password().isEmpty()||u.fragment()!=null)return null;
        String h=u.host().toLowerCase(Locale.ROOT);
        return h.equals("vivint.com")||h.endsWith(".vivint.com")||h.equals("vivintsky.com")||h.endsWith(".vivintsky.com")?u:null;
    }
    static String shape(String value){
        if(value==null||value.isEmpty())return "Empty";
        HttpUrl u=HttpUrl.parse(value);
        if(u!=null)return u.isHttps()?(trusted(value)!=null?"Vivint HTTPS address":"Other HTTPS address"):"Non-HTTPS address";
        if(value.startsWith("/")||value.contains("/"))return "Relative path or other reference";
        if(value.toLowerCase(Locale.ROOT).endsWith(".mp4"))return "MP4 filename";
        return "Opaque reference";
    }
    static String provider(String raw){
        String s=raw.toLowerCase(Locale.ROOT);
        if(s.isEmpty())return "Empty";
        if(s.contains("edge"))return "Edge-related";
        if(s.contains("cloud"))return "Cloud-related";
        if(s.contains("spacemonkey")||s.contains("smart_drive"))return "Smart Drive-related";
        if(s.equals("s3")||s.contains("aws"))return "S3/AWS-related";
        return "Other provider";
    }
    static File download(String value,File directory,java.util.function.BooleanSupplier allowed)throws IOException{
        HttpUrl url=trusted(value);
        if(url==null)throw new IOException("No trusted direct clip URL");
        if(!allowed.getAsBoolean())throw new IOException("Playback canceled");
        if(!directory.isDirectory()&&!directory.mkdirs())throw new IOException("Private cache unavailable");
        File result=File.createTempFile("event-", ".mp4",directory);
        boolean complete=false;
        try(Response response=HTTP.newCall(new Request.Builder().url(url).header("Accept","video/mp4, application/octet-stream").build()).execute()){
            if(!response.isSuccessful())throw new IOException("Clip HTTP "+response.code()+" (no redirect or credential forwarding)");
            ResponseBody body=response.body();
            if(body==null||body.contentLength()>MAX_BYTES)throw new IOException("Clip unavailable or too large");
            String type=body.contentType()==null?"":body.contentType().toString().toLowerCase(Locale.ROOT);
            if(!type.startsWith("video/mp4")&&!type.startsWith("application/octet-stream"))throw new IOException("Response is not MP4 media");
            try(InputStream in=body.byteStream();FileOutputStream out=new FileOutputStream(result)){
                byte[] buffer=new byte[32768];long bytes=0;int n;
                while((n=in.read(buffer))!=-1){
                    if(!allowed.getAsBoolean()||(bytes+=n)>MAX_BYTES)throw new IOException("Playback canceled or clip too large");
                    out.write(buffer,0,n);
                }
                if(bytes<12)throw new IOException("Empty clip");
            }
            try(RandomAccessFile f=new RandomAccessFile(result,"r")){f.seek(4);if(f.readInt()!=0x66747970)throw new IOException("Response is not a recognized MP4 file");}
            if(!allowed.getAsBoolean())throw new IOException("Playback canceled");
            complete=true;return result;
        }finally{if(!complete)result.delete();}
    }
}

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
    private static HttpUrl secureUrl(String value){
        if(value==null||value.length()>8192)return null;
        HttpUrl u=HttpUrl.parse(value);
        return u!=null&&u.isHttps()&&u.port()==443&&u.username().isEmpty()&&u.password().isEmpty()&&u.fragment()==null?u:null;
    }
    private static boolean wasabi(HttpUrl u){
        return u!=null&&(u.host().equals("wasabisys.com")||u.host().endsWith(".wasabisys.com"));
    }
    static String signatureShape(String raw){
        if(raw==null||raw.trim().isEmpty())return "Empty";
        if(raw.length()>8192)return "Oversized opaque value";
        HttpUrl url=HttpUrl.parse(raw);
        String q=url==null?raw:url.encodedQuery();
        if(q==null||q.isEmpty())return "URL without query";
        String lower=q.toLowerCase(Locale.ROOT);
        if(lower.contains("x-amz-signature=")&&lower.contains("x-amz-credential="))return "S3 signature v4 fields";
        if(lower.contains("signature=")&&lower.contains("awsaccesskeyid="))return "S3 signature v2 fields";
        if(raw.matches("[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+"))return "Three-part token-shaped value";
        if(url!=null)return "URL with other query fields";
        if(raw.contains("=")&&raw.contains("&"))return "Query-like value";
        return "Opaque value";
    }
    static HttpUrl thumbnailUrl(String provider,String raw){
        HttpUrl u=secureUrl(raw);
        return "wasabi".equalsIgnoreCase(provider)&&wasabi(u)?u:null;
    }
    static String suppliedClip(JSONObject event){
        String original=value(event,"clu");
        if(trusted(original)!=null)return original;
        if(!"wasabi".equalsIgnoreCase(value(event,"storage_provider")))return original;
        for(String field:new String[]{"clu","clpt","hdt"}){
            String raw=value(event,field);HttpUrl u=secureUrl(raw);
            if(!wasabi(u)||!signatureShape(raw).startsWith("S3 signature"))continue;
            String filename=u.pathSegments().get(u.pathSegments().size()-1);
            if(filename.toLowerCase(Locale.ROOT).endsWith(".mp4")&&(raw.equals(original)||filename.equals(original)))return raw;
        }
        return original;
    }
    static android.graphics.Bitmap thumbnail(String provider,String raw,java.util.function.BooleanSupplier allowed)throws IOException{return thumbnail(provider,raw,allowed,1280,720);}
    static android.graphics.Bitmap thumbnail(String provider,String raw,java.util.function.BooleanSupplier allowed,int maxWidth,int maxHeight)throws IOException{
        HttpUrl u=thumbnailUrl(provider,raw);
        if(u==null||!allowed.getAsBoolean())throw new IOException("Thumbnail source unavailable");
        try(Response response=HTTP.newCall(new Request.Builder().url(u).header("Accept","image/jpeg, image/png, image/webp").build()).execute()){
            if(!response.isSuccessful())throw new IOException("Thumbnail HTTP "+response.code());
            ResponseBody body=response.body();
            if(body==null||body.contentLength()>2097152L)throw new IOException("Thumbnail unavailable or too large");
            String type=body.contentType()==null?"":body.contentType().toString().toLowerCase(Locale.ROOT);
            if(!type.startsWith("image/jpeg")&&!type.startsWith("image/png")&&!type.startsWith("image/webp")&&!type.startsWith("application/octet-stream"))throw new IOException("Thumbnail response is not supported image media");
            ByteArrayOutputStream out=new ByteArrayOutputStream();
            try(InputStream in=body.byteStream()){
                byte[] buffer=new byte[8192];int n;
                while((n=in.read(buffer))!=-1){
                    if(!allowed.getAsBoolean()||out.size()+n>2097152)throw new IOException("Thumbnail canceled or too large");
                    out.write(buffer,0,n);
                }
            }
            byte[] bytes=out.toByteArray();
            android.graphics.BitmapFactory.Options options=new android.graphics.BitmapFactory.Options();
            options.inJustDecodeBounds=true;android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.length,options);
            if(options.outWidth<=0||options.outHeight<=0||options.outWidth>8192||options.outHeight>8192)throw new IOException("Unsupported image dimensions");
            options.inSampleSize=1;
            while(options.outWidth/options.inSampleSize>maxWidth||options.outHeight/options.inSampleSize>maxHeight)options.inSampleSize*=2;
            options.inJustDecodeBounds=false;
            if(!allowed.getAsBoolean())throw new IOException("Thumbnail canceled");
            android.graphics.Bitmap result=android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.length,options);
            if(result==null)throw new IOException("Thumbnail image decode failed");
            return result;
        }
    }
    static HttpUrl trusted(String value){
        if(value==null||value.length()>8192)return null;
        HttpUrl u=HttpUrl.parse(value);
        if(u==null||!u.isHttps()||u.port()!=443||!u.username().isEmpty()||!u.password().isEmpty()||u.fragment()!=null)return null;
        String h=u.host().toLowerCase(Locale.ROOT);
        if(h.equals("vivint.com")||h.endsWith(".vivint.com")||h.equals("vivintsky.com")||h.endsWith(".vivintsky.com"))return u;
        return wasabi(u)&&u.pathSegments().get(u.pathSegments().size()-1).toLowerCase(Locale.ROOT).endsWith(".mp4")&&signatureShape(value).startsWith("S3 signature")?u:null;
    }
    static String shape(String value){
        if(value==null||value.isEmpty())return "Empty";
        HttpUrl u=HttpUrl.parse(value);
        if(u!=null)return u.isHttps()?(wasabi(u)?"Wasabi HTTPS address":trusted(value)!=null?"Vivint HTTPS address":"Other HTTPS address"):"Non-HTTPS address";
        if(value.startsWith("/")||value.contains("/"))return "Relative path or other reference";
        if(value.toLowerCase(Locale.ROOT).endsWith(".mp4"))return "MP4 filename";
        return "Opaque reference";
    }
    static String provider(String raw){
        String s=raw.toLowerCase(Locale.ROOT);
        if(s.isEmpty())return "Empty";
        if("wasabi".equals(s))return "Wasabi cloud storage";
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

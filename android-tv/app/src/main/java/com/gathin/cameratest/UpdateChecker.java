package com.gathin.cameratest;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Read-only GitHub Releases checker for newer Android TV builds (android-v* tags). */
final class UpdateChecker {
    static final String RELEASES_URL="https://api.github.com/repos/RobbieSanders/vintlens/releases?per_page=15";
    static final String RELEASES_PAGE="https://github.com/RobbieSanders/vintlens/releases";
    private static final Pattern ANDROID_TAG=Pattern.compile("\"tag_name\"\\s*:\\s*\"android-v([0-9]+(?:\\.[0-9]+)*)\"");
    private static final OkHttpClient HTTP=new OkHttpClient.Builder()
        .connectTimeout(8,TimeUnit.SECONDS)
        .readTimeout(8,TimeUnit.SECONDS)
        .build();

    static final class Result {
        final String version;
        final String error;
        Result(String version,String error){this.version=version;this.error=error;}
    }

    static int compareVersions(String a,String b){
        if(a==null)a="";
        if(b==null)b="";
        String[] pa=a.trim().split("\\.");
        String[] pb=b.trim().split("\\.");
        int n=Math.max(pa.length,pb.length);
        for(int i=0;i<n;i++){
            int va=part(pa,i),vb=part(pb,i);
            if(va!=vb)return Integer.compare(va,vb);
        }
        return 0;
    }

    private static int part(String[] parts,int index){
        if(index>=parts.length)return 0;
        try{return Integer.parseInt(parts[index].replaceAll("[^0-9].*$",""));}
        catch(NumberFormatException e){return 0;}
    }

    static String findNewerAndroidVersion(String json,String currentVersion){
        if(json==null||json.isEmpty()||currentVersion==null||currentVersion.isEmpty())return null;
        String best=null;
        Matcher m=ANDROID_TAG.matcher(json);
        while(m.find()){
            String candidate=m.group(1);
            if(compareVersions(candidate,currentVersion)>0&&(best==null||compareVersions(candidate,best)>0))best=candidate;
        }
        return best;
    }

    static Result check(String currentVersion){
        Request request=new Request.Builder()
            .url(RELEASES_URL)
            .header("Accept","application/vnd.github+json")
            .header("User-Agent","VintLens-TV")
            .build();
        try(Response response=HTTP.newCall(request).execute()){
            if(!response.isSuccessful())return new Result(null,"Update check failed (HTTP "+response.code()+").");
            ResponseBody body=response.body();
            String json=body!=null?body.string():"";
            return new Result(findNewerAndroidVersion(json,currentVersion),null);
        }catch(Exception e){
            return new Result(null,"Update check failed. Try again later.");
        }
    }
}

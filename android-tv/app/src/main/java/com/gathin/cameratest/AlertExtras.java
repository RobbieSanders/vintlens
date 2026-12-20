package com.gathin.cameratest;

import android.content.Context;
import android.content.SharedPreferences;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import org.json.JSONArray;
import org.json.JSONObject;

final class AlertExtras {
    private static final long KEEP=24*60*60*1000L;
    private static final int MAX=300;
    private final SharedPreferences prefs;
    AlertExtras(Context c){prefs=c.getApplicationContext().getSharedPreferences("alert_local_history",Context.MODE_PRIVATE);}
    static String hash(String input){
        try{
            byte[] bytes=MessageDigest.getInstance("SHA-256").digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder b=new StringBuilder();
            for(byte v:bytes)b.append(String.format(Locale.ROOT,"%02x",v&255));
            return b.toString();
        }catch(java.security.NoSuchAlgorithmException e){throw new IllegalStateException(e);}
    }
    static boolean quiet(int minute,int start,int end){
        if(start==end)return true;
        return start<end?minute>=start&&minute<end:minute>=start||minute<end;
    }
    static String panel(String key){
        int i=key.indexOf(':');return i>0?key.substring(0,i):"";
    }
    static String cameraKey(String panel,String camera){
        return "cameraAlert:"+hash(panel+":"+camera.trim().toLowerCase(Locale.ROOT));
    }
    synchronized boolean first(String key,long now){
        String id=hash(key);
        Map<String,?> all=prefs.getAll();
        Object old=all.get("seen:"+id);
        if(old instanceof Long&&now>=(Long)old&&now-(Long)old<KEEP)return false;
        SharedPreferences.Editor e=prefs.edit().putLong("seen:"+id,now);
        List<Map.Entry<String,?>> live=new ArrayList<>();
        for(Map.Entry<String,?> item:all.entrySet()){
            if(!item.getKey().startsWith("seen:")||!(item.getValue() instanceof Long))continue;
            long time=(Long)item.getValue();
            if(now<time||now-time>=KEEP)e.remove(item.getKey());
            else if(!item.getKey().equals("seen:"+id))live.add(item);
        }
        live.sort(Comparator.comparingLong(x->(Long)x.getValue()));
        for(int i=0;i<=live.size()-MAX;i++)e.remove(live.get(i).getKey());
        e.apply();return true;
    }
    synchronized void record(String kind,String outcome){record(kind,outcome,"");}
    synchronized void record(String kind,String outcome,String camera){
        try{
            JSONArray old=new JSONArray(prefs.getString("history","[]")),next=new JSONArray();
            JSONObject item=new JSONObject().put("time",System.currentTimeMillis()).put("kind",kind).put("outcome",outcome);
            if(camera!=null&&!camera.isEmpty())item.put("camera",camera);
            next.put(item);
            for(int i=0;i<Math.min(79,old.length());i++)next.put(old.getJSONObject(i));
            prefs.edit().putString("history",next.toString()).apply();
        }catch(Exception ignored){}
    }
    synchronized String report(){
        StringBuilder out=new StringBuilder();
        try{
            JSONArray list=new JSONArray(prefs.getString("history","[]"));
            for(int i=0;i<list.length();i++){
                JSONObject item=list.getJSONObject(i);
                String cam=item.optString("camera","");
                out.append(EventTimestamp.display(item.optLong("time"))).append("  ·  ")
                    .append(item.optString("kind")).append(cam.isEmpty()?"":"  ·  "+cam).append("\n").append(item.optString("outcome")).append("\n\n");
            }
        }catch(Exception ignored){}
        return out.length()==0?"No notification decisions recorded yet.":out.toString();
    }
    synchronized void clear(){prefs.edit().clear().apply();}
}

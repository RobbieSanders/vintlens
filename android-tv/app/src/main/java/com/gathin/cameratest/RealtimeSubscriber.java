package com.gathin.cameratest;

import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.json.*;
import okhttp3.*;

final class RealtimeSubscriber implements Runnable {
    // Public subscribe key documented by vivintpy; account channel comes only from authuser.
    // Read-only Subscribe V2: https://www.pubnub.com/docs/sdks/rest-api/subscribe-v-2
    private static final String SUBSCRIBE_KEY="sub-c-6fb03d68-6a78-11e2-ae8f-12313f022c90";
    static final class Config {
        final String channel,uuid;
        final Set<String> panels;
        Config(String channel,String uuid,Set<String> panels){
            this.channel=channel;this.uuid=uuid;this.panels=Collections.unmodifiableSet(new HashSet<>(panels));
        }
    }
    static final class Ding {
        final String panel,partition,device;
        final long time;
        Ding(String panel,String partition,String device,long time){
            this.panel=panel;this.partition=partition;this.device=device;this.time=time;
        }
    }
    interface Listener {
        void status(String message);
        void signals(int messages,int dings,int visitorHints);
        void doorbell(RealtimeSubscriber source,Config config,String session,Ding ding);
        default void cameraHint(RealtimeSubscriber source,String session,String panel,String device,long time){}
    }
    private final SessionVault vault;
    private final Listener listener;
    private final OkHttpClient http=new OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).connectTimeout(10,TimeUnit.SECONDS).readTimeout(330,TimeUnit.SECONDS)
        .callTimeout(345,TimeUnit.SECONDS).build();
    private volatile boolean closed;
    private volatile Call pending;
    private Thread thread;
    RealtimeSubscriber(SessionVault vault,Listener listener){this.vault=vault;this.listener=listener;}
    synchronized void start(){if(thread==null&&!closed){thread=new Thread(this,"vintlens-realtime");thread.start();}}
    synchronized void close(){
        closed=true;
        Call call=pending;if(call!=null)call.cancel();
        if(thread!=null)thread.interrupt();
    }
    static boolean cameraHint(JSONObject d){
        if(d==null||!numericId(d.optString("_id")))return false;
        if(activeFlag(d.opt("vdt"))||activeFlag(d.opt("ctd")))return true;
        Set<String> keys=new HashSet<>();
        Iterator<String> iterator=d.keys();
        while(iterator.hasNext())keys.add(iterator.next());
        return keys.equals(new HashSet<>(Arrays.asList("_id","t")))
            ||keys.equals(new HashSet<>(Arrays.asList("_id","act","s")))
            ||keys.equals(new HashSet<>(Arrays.asList("_id","deter_on_duty","t")));
    }
    static boolean activeFlag(Object value){
        if(Boolean.TRUE.equals(value))return true;
        if(value instanceof Number)return ((Number)value).doubleValue()>0;
        if(value instanceof String){String s=((String)value).trim();return "true".equalsIgnoreCase(s)||s.matches("[1-9][0-9]{0,17}");}
        return false;
    }
    static long publishMillis(String token){
        if(token==null||!token.matches("[0-9]{17}"))return -1;
        try{return Long.parseLong(token)/10000L;}catch(NumberFormatException e){return -1;}
    }
    static boolean fresh(long published,long now){return published>0&&published<=now+5000L&&now-published<=45000L;}
    static boolean numericId(String value){return value!=null&&value.matches("[0-9]{1,20}");}
    static boolean crossSourceDuplicate(long first,long second){return first>0&&second>0&&Math.abs(first-second)<=45000L;}
    private boolean liveSession(String marker){return !closed&&marker.equals(vault.sessionMarker());}
    private void status(String value){if(!closed)listener.status(value);}
    private void sleep(long delay)throws InterruptedException{Thread.sleep(delay);}
    @Override public void run(){
        int failures=0;
        while(!closed){
            try{
                status("Discovering account subscription");
                String marker=vault.sessionMarker();
                if(marker.isEmpty()){status("Session unavailable; history fallback");sleep(30000);continue;}
                Config config=vault.use(VivintClient::realtimeConfig);
                if(!liveSession(marker))break;
                String cursor="0";int region=0;
                while(liveSession(marker)){
                    HttpUrl url=new HttpUrl.Builder().scheme("https").host("ps.pndsn.com")
                        .addPathSegment("v2").addPathSegment("subscribe").addPathSegment(SUBSCRIBE_KEY)
                        .addPathSegment(config.channel).addPathSegment("0").addQueryParameter("uuid",config.uuid)
                        .addQueryParameter("tt",cursor).addQueryParameter("tr",String.valueOf(region)).build();
                    Request request=new Request.Builder().url(url).header("Accept","application/json").build();
                    Call call=http.newCall(request);
                    synchronized(this){if(closed)return;pending=call;}
                    long began=android.os.SystemClock.elapsedRealtime();
                    JSONObject body;
                    try(Response response=call.execute()){
                        if(!response.isSuccessful()){
                            int code=response.code();
                            status("Subscription HTTP "+code+"; history fallback");
                            if(code==401||code==403||code==429){sleep(300000L);break;}
                            throw new java.io.IOException("Subscription response rejected");
                        }
                        ResponseBody content=response.body();
                        if(content==null||content.source().request(524289L))throw new java.io.IOException("Subscription response unavailable or oversized");
                        body=new JSONObject(content.source().readUtf8());
                    }finally{pending=null;}
                    if(!liveSession(marker))break;
                    JSONObject next=body.optJSONObject("t");
                    String nextCursor=next==null?"":next.optString("t","");
                    int nextRegion=next==null?-1:next.optInt("r",-1);
                    if(!nextCursor.matches("[0-9]{17}")||nextRegion<0)throw new java.io.IOException("Invalid subscription cursor");
                    boolean initial="0".equals(cursor);
                    cursor=nextCursor;region=nextRegion;failures=0;
                    status("Connected; waiting for real-time events");
                    if(!initial){
                        JSONArray messages=body.optJSONArray("m");int total=0,dings=0,visitors=0;
                        if(messages!=null)for(int i=0;i<Math.min(messages.length(),256);i++){
                            if(closed)break;
                            JSONObject envelope=messages.optJSONObject(i);
                            if(envelope==null||!config.channel.equals(envelope.optString("c"))||envelope.optInt("e",0)!=0)continue;
                            total++;
                            JSONObject message=envelope.optJSONObject("d"),published=envelope.optJSONObject("p");
                            long time=publishMillis(published==null?null:published.optString("t"));
                            if(message==null||!fresh(time,System.currentTimeMillis())||!"account_partition".equals(message.optString("t"))||!"u".equals(message.optString("op")))continue;
                            String panel=message.optString("panid"),partition=message.optString("parid");
                            if(!config.panels.contains(panel)||!numericId(partition))continue;
                            JSONObject data=message.optJSONObject("da");JSONArray devices=data==null?null:data.optJSONArray("d");
                            if(devices==null)continue;
                            for(int j=0;j<Math.min(devices.length(),128);j++){
                                JSONObject d=devices.optJSONObject(j);
                                if(d==null||!numericId(d.optString("_id")))continue;
                                if(activeFlag(d.opt("vdt")))visitors++;
                                if(activeFlag(d.opt("dng"))){
                                    dings++;
                                    if(!closed)listener.doorbell(this,config,marker,new Ding(panel,partition,d.optString("_id"),time));
                                }else if(cameraHint(d)&&!closed)listener.cameraHint(this,marker,panel,d.optString("_id"),time);
                            }
                        }
                        if(total>0)listener.signals(total,dings,visitors);
                    }
                    if(android.os.SystemClock.elapsedRealtime()-began<500)sleep(500);
                }
            }catch(InterruptedException e){if(closed)return;Thread.currentThread().interrupt();return;}
            catch(Exception e){
                if(closed)return;
                failures=Math.min(6,failures+1);
                long delay=Math.min(120000L,2000L*(1L<<failures));
                status("Subscription disconnected; retry in "+delay/1000L+"s; history fallback");
                try{sleep(delay);}catch(InterruptedException interrupted){return;}
            }
        }
    }
}

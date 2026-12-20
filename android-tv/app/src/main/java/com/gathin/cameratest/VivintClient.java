package com.gathin.cameratest;

import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import okhttp3.Cookie;
import okhttp3.CookieJar;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okhttp3.MediaType;
import java.util.concurrent.TimeUnit;
import java.util.Locale;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class VivintClient {
    private static final String ID = "https://id.vivint.com";
    private static final String API = "https://www.vivintsky.com/api";
    private static final String CALLBACK = "vivint://app/oauth_redirect";
    private static final class SessionCookies implements CookieJar {
        private final List<Cookie> values = new ArrayList<>();
        @Override public synchronized void saveFromResponse(HttpUrl url, List<Cookie> incoming) {
            for(Cookie c:incoming) {
                values.removeIf(old -> old.name().equals(c.name()) && old.domain().equals(c.domain()) && old.path().equals(c.path()));
                if(c.expiresAt()>System.currentTimeMillis()) values.add(c);
            }
        }
        @Override public synchronized List<Cookie> loadForRequest(HttpUrl url) {
            values.removeIf(c -> c.expiresAt()<=System.currentTimeMillis());
            List<Cookie> result=new ArrayList<>();
            for(Cookie c:values) if(c.matches(url)) result.add(c);
            result.sort((a,b)->Integer.compare(b.path().length(),a.path().length()));
            return result;
        }
        synchronized void clear(){values.clear();}
    }
    private static final okhttp3.ConnectionPool CONNECTIONS=new okhttp3.ConnectionPool(5,60,TimeUnit.SECONDS);
    private final SessionCookies cookies = new SessionCookies();
    private final OkHttpClient http = new OkHttpClient.Builder()
        .connectionPool(CONNECTIONS).cookieJar(cookies).followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).connectTimeout(15,TimeUnit.SECONDS)
        .readTimeout(20,TimeUnit.SECONDS).callTimeout(35,TimeUnit.SECONDS).build();
    private String verifier, state, username, password, token, mfaType, refreshToken;
    private long accessUntil;

    static final class Camera {
        final String name,key;
        final List<Stream> streams;
        Camera(String name,String key,List<Stream> streams) { this.name=name;this.key=key;this.streams=streams; }
    }
    static final class Stream {
        final String label, address, username, password;
        Stream(String label,String address,String username,String password){
            this.label=label;this.address=address;this.username=username;this.password=password;
        }
        String endpoint(){
            URI u=URI.create(address);
            return u.getHost()+":"+(u.getPort()==-1?554:u.getPort());
        }
    }
    private static String enc(String s) throws Exception {
        return URLEncoder.encode(s, "UTF-8");
    }
    private static String random() {
        byte[] b = new byte[40];
        new SecureRandom().nextBytes(b);
        return Base64.encodeToString(b, Base64.URL_SAFE | Base64.NO_WRAP);
    }
    private static String stage(URI uri) {
        String p=uri.getPath();
        if(p.equals("/oauth2/auth")) return "OAuth setup";
        if(p.equals("/idp/api/submit")) return "Account sign-in";
        if(p.equals("/idp/api/validate")) return "Verification code";
        if(p.equals("/oauth2/token")) return "Token exchange";
        if(p.equals("/api/authuser")) return "Account discovery";
        if(p.startsWith("/api/systems/")) return "Device discovery";
        if(p.startsWith("/api/panel-login/")) return "Panel authorization";
        return "Authentication continuation";
    }
    private static String safeError(URI uri,int status,JSONObject result,int cookieCount) {
        String label=stage(uri)+": HTTP "+status;
        String msg=result.optString("msg",result.optString("message",""));
        if("Invalid username and/or password".equalsIgnoreCase(msg)) return label+" (Vivint rejected the email or password).";
        String code=result.optString("error","");
        String description=(msg+" "+code+" "+result.optString("error_description","")+" "+result.optString("errorMessage","")).toLowerCase(Locale.ROOT);
        if(status==429 || description.contains("too many") || description.contains("rate limit"))
            return label+" (rate limited; stop and try later).";
        if(uri.getPath().equals("/idp/api/validate")){
            String info=" [session cookies: "+cookieCount+"]";
            if(description.contains("expired")) return label+" (expired verification or session)."+info;
            if(description.contains("session") || description.contains("cookie") || description.contains("challenge"))
                return label+" (session or challenge rejected)."+info;
            if(description.contains("invalid") || description.contains("incorrect") || description.contains("wrong") || description.contains("mismatch"))
                return label+" (verification rejected)."+info;
            if(description.contains("required") || description.contains("missing"))
                return label+" (required verification data missing)."+info;
            return label+" (verification rejected; no recognized reason)."+info;
        }
        switch(code) {
            case "invalid_request": case "invalid_client": case "invalid_grant":
            case "unauthorized_client": case "unsupported_grant_type": case "invalid_scope":
            case "access_denied": case "login_required": case "interaction_required":
            case "temporarily_unavailable": case "server_error":
                return label+" ("+code+").";
            default: return label+" (no recognized error code).";
        }
    }
    private static String query(String... pairs) throws Exception {
        StringBuilder b = new StringBuilder();
        for (int i=0;i<pairs.length;i+=2) {
            if (i>0) b.append('&');
            b.append(enc(pairs[i])).append('=').append(enc(pairs[i+1]));
        }
        return b.toString();
    }
    private static JSONObject object(String... pairs) throws Exception {
        JSONObject o = new JSONObject();
        for (int i=0;i<pairs.length;i+=2) o.put(pairs[i],pairs[i+1]);
        return o;
    }
    private JSONObject request(String address, String body, String contentType, boolean authorized) throws Exception {
        URI uri = URI.create(address);
        String host = uri.getHost();
        if (!"https".equals(uri.getScheme()) || uri.getUserInfo()!=null ||
            uri.getPort()!=-1 || !(authorized ? "www.vivintsky.com".equals(host) : "id.vivint.com".equals(host))) {
            throw new Exception("Unexpected authentication destination.");
        }
        HttpUrl url=HttpUrl.get(address);
        int cookieCount=cookies.loadForRequest(url).size();
        Request.Builder req=new Request.Builder().url(url).header("Accept","*/*");
        if(authorized){
            if(token==null || token.isEmpty()) throw new Exception("Sign in first.");
            req.header("Authorization","Bearer "+token);
        }
        if(body!=null) req.post(RequestBody.create(body,MediaType.get(contentType)));
        try(Response response=http.newCall(req.build()).execute()){
            int status=response.code();
            if(status>=300 && status<400){
                String location=response.header("Location");
                if(location==null) throw new Exception("Unexpected redirect.");
                return object("location",location);
            }
            ResponseBody data=response.body();
            String raw="";
            if(data!=null){
                try(InputStream stream=data.byteStream(); ByteArrayOutputStream out=new ByteArrayOutputStream()){
                    byte[] buf=new byte[8192]; int n;
                    while((n=stream.read(buf))!=-1){
                        if(out.size()+n>8*1024*1024) throw new Exception("Response too large.");
                        out.write(buf,0,n);
                    }
                    raw=new String(out.toByteArray(),StandardCharsets.UTF_8);
                }
            }
            JSONObject result;
            try{result=new JSONObject(raw);}
            catch(Exception e){
                if(status>=400) throw new Exception(stage(uri)+": HTTP "+status+" (non-JSON response; session cookies: "+cookieCount+").");
                return new JSONObject();
            }
            if(status>=400){
                if(!authorized && uri.getPath().equals("/idp/api/submit") && mfaType==null &&
                   (result.has("validate") || result.has("mfa") ||
                    "Multi-factor authentication required".equals(result.optString("msg",result.optString("message",""))))) return result;
                throw new Exception(safeError(uri,status,result,cookieCount));
            }
            return result;
        }
    }
    private JSONObject get(String address,boolean authorized) throws Exception {
        return request(address,null,null,authorized);
    }
    private JSONObject postJson(String address,JSONObject data) throws Exception {
        return request(address,data.toString(),"text/plain; charset=utf-8",false);
    }
    private static String param(URI uri,String name) throws Exception {
        String q=uri.getRawQuery();
        if(q==null) return "";
        for(String pair:q.split("&")) {
            String[] parts=pair.split("=",2);
            if(java.net.URLDecoder.decode(parts[0],"UTF-8").equals(name))
                return parts.length==2?java.net.URLDecoder.decode(parts[1],"UTF-8"):"";
        }
        return "";
    }
    private JSONObject finish(JSONObject response) throws Exception {
        for(int i=0;i<5;i++) {
            if (response.has("access_token")) return response;
            String next=response.optString("location",response.optString("url",""));
            if(next.isEmpty()) break;
            URI uri=URI.create(ID+"/").resolve(next);
            if ("vivint".equals(uri.getScheme())) {
                if(!"app".equals(uri.getHost()) || !"/oauth_redirect".equals(uri.getPath()) ||
                   !state.equals(param(uri,"state"))) throw new Exception("OAuth state validation failed.");
                String code=param(uri,"code");
                if(code.isEmpty()) throw new Exception("Missing authorization code.");
                return request(ID+"/oauth2/token",query("grant_type","authorization_code","client_id","ios",
                    "redirect_uri",CALLBACK,"code",code,"code_verifier",verifier),
                    "application/x-www-form-urlencoded",false);
            }
            response=get(uri.toString(),false);
        }
        return response;
    }
    private boolean accept(JSONObject response) throws Exception {
        if(response.has("validate") || "Multi-factor authentication required".equals(response.optString("msg",response.optString("message","")))) {
            mfaType="code"; return false;
        }
        if(response.has("mfa")) { mfaType="mfa"; return false; }
        JSONObject result=finish(response);
        takeTokens(result,null);
        password=null; username=null; verifier=null; state=null; mfaType=null;
        return true;
    }
    private void takeTokens(JSONObject response,String previousRefresh) throws Exception {
        token=response.optString("access_token","");
        if(token.isEmpty())throw new Exception("Authentication response did not contain an access token.");
        refreshToken=response.optString("refresh_token",previousRefresh==null?"":previousRefresh);
        long now=System.currentTimeMillis();
        long lifetime=response.optLong("expires_in",0);
        accessUntil=now+Math.max(30,Math.min(lifetime>0?lifetime:300,86400))*1000L;
        try{
            String id=response.optString("id_token","");
            String[] parts=id.split("\\.");
            if(parts.length==3){
                JSONObject claims=new JSONObject(new String(Base64.decode(parts[1],Base64.URL_SAFE|Base64.NO_WRAP),StandardCharsets.UTF_8));
                long exp=claims.optLong("exp",0)*1000L;
                if(exp>0)accessUntil=lifetime>0?Math.min(accessUntil,exp):Math.min(now+86400000L,exp);
            }
        }catch(Exception ignored){}
    }
    void restore(String access,String refresh,long until){token=access;refreshToken=refresh;accessUntil=until;}
    String access(){return token;}
    String refresh(){return refreshToken;}
    long accessUntil(){return accessUntil;}
    void renew() throws Exception {
        if(refreshToken==null||refreshToken.isEmpty())throw new Exception("Full sign-in required.");
        String previous=refreshToken;
        JSONObject response=request(ID+"/oauth2/token?client_id=ios",
            query("grant_type","refresh_token","refresh_token",previous),"application/x-www-form-urlencoded",false);
        takeTokens(response,previous);
    }
    boolean login(String user,String pass) throws Exception {
        username=user; password=pass;
        do { verifier=random().replaceAll("[^a-zA-Z0-9]",""); } while(verifier.length()<43);
        state=random();
        String challenge=Base64.encodeToString(MessageDigest.getInstance("SHA-256")
            .digest(verifier.getBytes(StandardCharsets.UTF_8)),Base64.URL_SAFE|Base64.NO_WRAP|Base64.NO_PADDING);
        JSONObject initial=get(ID+"/oauth2/auth?"+query("response_type","code","client_id","ios",
            "scope","openid email devices email_verified","redirect_uri",CALLBACK,"state",state,
            "code_challenge",challenge,"code_challenge_method","S256"),false);
        if(initial.optString("location").startsWith(CALLBACK)) return accept(initial);
        return accept(postJson(ID+"/idp/api/submit?client_id=ios",object("username",user,"password",pass)));
    }
    boolean verify(String code) throws Exception {
        if(mfaType==null || password==null) throw new Exception("Start sign-in again.");
        if(!code.matches("[0-9]{4,10}")) throw new Exception("Verification code must contain only digits.");
        return accept(postJson(ID+"/idp/api/"+("code".equals(mfaType)?"validate":"submit")+"?client_id=ios",
            object(mfaType,code,"username",username,"password",password)));
    }
    private static boolean privateIpv4(String host) {
        if(host==null) return false;
        String[] p=host.split("\\.",-1);
        if(p.length!=4) return false;
        int[] x=new int[4];
        try {
            for(int i=0;i<4;i++) {
                if(!p[i].matches("[0-9]{1,3}")) return false;
                x[i]=Integer.parseInt(p[i]);
                if(x[i]>255) return false;
            }
        } catch(Exception e){ return false; }
        return x[0]==10 || (x[0]==172 && x[1]>=16 && x[1]<=31) || (x[0]==192 && x[1]==168);
    }
    private static List<Stream> streams(JSONObject camera,JSONObject credentials) {
        List<Stream> result=new ArrayList<>();
        if(camera.optBoolean("cpri",false)) return result;
        String user=credentials.optString("n",""),pass=credentials.optString("pswd","");
        if(user.isEmpty()||pass.isEmpty())return result;
        Set<String> seen=new HashSet<>();
        for(String key:new String[]{"cius","ciu"}) {
            JSONArray a=camera.optJSONArray(key);
            if(a==null)continue;
            String label=key.equals("cius")?"SD":"HD";
            for(int i=0;i<a.length();i++){
                try{
                    URI raw=URI.create(a.getString(i));
                    if(!"rtsp".equalsIgnoreCase(raw.getScheme())||!privateIpv4(raw.getHost())||
                       raw.getUserInfo()!=null||raw.getFragment()!=null)continue;
                    String address=raw.toString();
                    int suffix=address.lastIndexOf(",audio=opus");
                    if(suffix>=0 && suffix+",audio=opus".length()==address.length()){
                        String clean=address.substring(0,suffix);
                        if(seen.add(clean)) result.add(new Stream(label+" (without Opus option)",clean,user,pass));
                    }
                    if(seen.add(address))result.add(new Stream(label,address,user,pass));
                    if(result.size()>=8)return result;
                }catch(Exception ignored){}
            }
        }
        return result;
    }
    List<Camera> cameras() throws Exception {
        JSONObject account=get(API+"/authuser",true);
        JSONObject user=account.optJSONObject("u");
        JSONArray systems=user==null?null:user.optJSONArray("system");
        if(systems==null || systems.length()==0)
            throw new Exception("No compatible panel returned. This account may use Vivint's newer platform.");
        List<Camera> result=new ArrayList<>();
        Set<String> seen=new HashSet<>();
        int found=0;
        for(int i=0;i<systems.length();i++) {
            JSONObject s=systems.optJSONObject(i);
            if(s==null) continue;
            String panel=s.optString("panid","");
            if(!panel.matches("[0-9]+")) continue;
            JSONObject response=get(API+"/systems/"+panel+"?includerules=false",true);
            JSONObject system=response.optJSONObject("system");
            JSONArray partitions=system==null?null:system.optJSONArray("par");
            if(partitions==null) continue;
            JSONObject creds=null;
            for(int j=0;j<partitions.length();j++) {
                JSONObject partition=partitions.optJSONObject(j);
                JSONArray devices=partition==null?null:partition.optJSONArray("d");
                if(devices==null) continue;
                for(int k=0;k<devices.length();k++) {
                    JSONObject d=devices.optJSONObject(k);
                    if(d==null || !(d.has("ciu") || d.has("cius"))) continue;
                    if(!seen.add(panel+":"+d.optString("_id",String.valueOf(k)))) continue;
                    found++;
                    if(d.optBoolean("cpri",false)) continue;
                    if(creds==null) creds=get(API+"/panel-login/"+panel,true);
                    List<Stream> available=streams(d,creds);
                    if(!available.isEmpty()) result.add(new Camera(d.optString("n","Camera "+found),panel+":"+d.optString("_id",String.valueOf(k)),available));
                }
            }
        }
        if(result.isEmpty()) throw new Exception("No usable local streams returned. Camera privacy or account compatibility may be the cause.");
        return result;
    }
    // Diagnostic output contains schema field names and types only, not arbitrary values.
    private static String schema(JSONObject obj){
        if(obj==null)return "(none)";
        java.util.TreeMap<String,String> fields=new java.util.TreeMap<>();
        java.util.Iterator<String> keys=obj.keys();
        while(keys.hasNext()&&fields.size()<160){
            String k=keys.next();
            if(!k.matches("[a-zA-Z][a-zA-Z0-9_]{0,39}"))continue;
            Object v=obj.opt(k);
            String type=v instanceof JSONObject?"object":v instanceof JSONArray?"array":v instanceof Boolean?"bool":v instanceof Number?"number":v instanceof String?"string":"null";
            if(v instanceof Boolean&&k.toLowerCase(Locale.ROOT).matches(".*(record|playback|dvr|storage|sdcard|continuous).*"))type+="="+v;
            fields.put(k,type);
        }
        StringBuilder b=new StringBuilder();
        for(java.util.Map.Entry<String,String> e:fields.entrySet()){if(b.length()>0)b.append(", ");b.append(e.getKey()).append(":").append(e.getValue());}
        return b.length()==0?"(none)":b.toString();
    }
    private static String recordingValue(JSONObject camera,String key){
        Object value=camera.opt(key);
        if(value instanceof Boolean)return value.toString();
        if(value instanceof Number){double n=((Number)value).doubleValue();
            if(!Double.isFinite(n)||n<0||n>1000000000000000d)return "Unavailable";
            if(key.endsWith("_percentage")&&n<=1)return String.format(Locale.US,"%.0f%% (fraction %.3f)",n*100,n);
            return value.toString();
        }
        if(value instanceof String){
            String v=((String)value).trim();
            // Status enum strings only; never include arbitrary text or network addresses.
            if(("edge_dvr_recording_status".equals(key)||"sd_card_status".equals(key))&&v.matches("[A-Za-z][A-Za-z_ -]{0,39}"))return v;
            if("sd_card_capacity_bytes".equals(key)&&v.matches("[0-9]{1,15}"))return v;
        }
        return "Not reported";
    }
    String recordingDiagnostics()throws Exception{
        JSONObject account=get(API+"/authuser",true);
        JSONObject user=account.optJSONObject("u");
        JSONArray systems=user==null?null:user.optJSONArray("system");
        if(systems==null)throw new Exception("No compatible panels.");
        StringBuilder out=new StringBuilder("Recording capability (read-only)\nNo credentials, addresses, IDs or footage.\n");
        int total=0;
        String[][] fields={
            {"uses_dvr","DVR enabled"},
            {"edge_dvr_recording_status","Edge recording status"},
            {"sd_card_stored_video_days","Stored video days"},
            {"sd_card_status","Storage status"},
            {"sd_card_remaining_life_percentage","Storage life (%)"},
            {"sd_dvr_camera_record_percentage","Recording percentage"},
            {"sd_dvr_playback_service_is_provisioned","Playback provisioned"},
            {"sd_dvr_playback_service_is_running","Playback running"}
        };
        for(int i=0;i<systems.length();i++){
            JSONObject entry=systems.optJSONObject(i);if(entry==null)continue;
            String panel=entry.optString("panid","");if(!panel.matches("[0-9]+"))continue;
            JSONObject sys=get(API+"/systems/"+panel+"?includerules=false",true).optJSONObject("system");
            if(sys==null)continue;
            JSONArray services=sys.optJSONArray("srvs");
            boolean smartDrive=false;
            if(services!=null)for(int j=0;j<services.length();j++){
                JSONObject service=services.optJSONObject(j);
                if(service!=null&&"SPMO_DVR".equals(service.optString("t")))smartDrive=true;
            }
            out.append("\nSystem ").append(i+1).append(" - Smart Drive reported: ").append(smartDrive?"Yes":"No").append("\n");
            JSONArray partitions=sys.optJSONArray("par");if(partitions==null)continue;
            for(int j=0;j<partitions.length();j++){
                JSONObject part=partitions.optJSONObject(j);if(part==null)continue;
                JSONArray devices=part.optJSONArray("d");if(devices==null)continue;
                for(int k=0;k<devices.length();k++){
                    JSONObject dev=devices.optJSONObject(k);if(dev==null||!(dev.has("ciu")||dev.has("cius")))continue;
                    total++;
                    String name=dev.optString("n","").toLowerCase(Locale.ROOT);
                    String label;
                    switch(name){case "driveway":label="Driveway";break;case "doorbell":label="Doorbell";break;case "backyard":label="Backyard";break;case "living room":label="Living Room";break;default:label="Camera "+total;}
                    out.append("\n").append(label).append("\n");
                    for(String[] field:fields)out.append(field[1]).append(": ").append(recordingValue(dev,field[0])).append("\n");
                }
            }
        }
        out.append("\nCamera count: ").append(total);
        return out.toString();
    }
    static final class History{
        final String kind,camera,panel,device,clip,thumbnail,storageProvider,clipAuth,hdAuth,historyId;final long time;
        History(String kind,String camera,long time,String panel,String device,String clip,String thumbnail,String storageProvider,String clipAuth,String hdAuth,String historyId){this.historyId=historyId;this.kind=kind;this.camera=camera;this.time=time;this.panel=panel;this.device=device;this.clip=clip;this.thumbnail=thumbnail;this.storageProvider=storageProvider;this.clipAuth=clipAuth;this.hdAuth=hdAuth;}
    }
    static final class EventStats {
        int received,recognized,unknown,invalidTime,unmatched,historyResponses,historyFailures;
        int iconFields,messageFields,deviceFields,contextFields;
        String lastKind="";
        long lastEventTime=0,latestReceived=0;
        final Map<String,Integer> formats=new java.util.TreeMap<>();
        String assumedZone="UTC";
        int knownTypesBeforeTime=0,tooOld=0,future=0;
        final RecordingFields recordingFields=new RecordingFields();
        long lastUnknownTime=0;
        String lastUnknownCategory="";
        final Map<String,Integer> recognizedTypes=new java.util.TreeMap<>();
        final Map<String,Integer> unknownCategories=new java.util.TreeMap<>();
        void unrecognized(JSONObject event,long time){
            unknown++;
            if(event==null)return;
            String category=SecurityPolicy.unknownEventCategory(event.optString("icon",""),event.optString("me",""));
            unknownCategories.put(category,unknownCategories.getOrDefault(category,0)+1);
            if(time>=lastUnknownTime){lastUnknownTime=time;lastUnknownCategory=category;}
        }
        void inspectTime(JSONObject event,long time,String kind,java.time.ZoneId zone){
            assumedZone=zone.getId();
            String format=EventTimestamp.format(event.optString("ts",""));
            formats.put(format,formats.getOrDefault(format,0)+1);
            if(kind!=null)knownTypesBeforeTime++;
            if(time>latestReceived)latestReceived=time;
        }
        void inspect(JSONObject event){
            received++;
            if(event==null)return;
            if(event.has("icon"))iconFields++;
            if(event.has("me"))messageFields++;
            if(event.has("dn"))deviceFields++;
            if(event.optJSONObject("pnlctx")!=null)contextFields++;
        }
        void recognized(String kind,long time){
            recognized++;
            recognizedTypes.put(kind,recognizedTypes.getOrDefault(kind,0)+1);
            if(time>=lastEventTime){lastEventTime=time;lastKind=kind;}
        }
        String report(){
            return "History responses: "+historyResponses+" · failed: "+historyFailures
                +"\nEvents received: "+received+" · recognized: "+recognized+" · unrecognized: "+unknown
                +"\nInvalid timestamp: "+invalidTime+" · camera not matched: "+unmatched
                +"\nFields present (counts): icon "+iconFields+", message "+messageFields+", device "+deviceFields+", context "+contextFields
                +"\nTimestamp formats: "+formats+" · assumed zone: "+assumedZone
                +"\nLatest received time (TV clock): "+EventTimestamp.display(latestReceived)
                +"\nKnown types before time filtering: "+knownTypesBeforeTime
                +"\nLatest recognized type: "+(lastKind.isEmpty()?"None":lastKind)+" · "+EventTimestamp.display(lastEventTime)
                +"\nRecognized types: "+recognizedTypes
                +"\nUnrecognized categories: "+unknownCategories
                +"\nLatest unrecognized: "+(lastUnknownCategory.isEmpty()?"None":lastUnknownCategory)+" · "+EventTimestamp.display(lastUnknownTime)
                +"\nOutside alert time window: old "+tooOld+", future "+future;
        }
    }
    private static long eventTime(JSONObject event,java.time.ZoneId zone){
        return EventTimestamp.parse(event.optString("ts",""),zone);
    }
    private static String eventDevice(JSONObject event){
        String name=event.optString("dn","").trim();
        JSONObject ctx=event.optJSONObject("pnlctx");
        if(name.isEmpty()&&ctx!=null)name=ctx.optString("dn","").trim();
        return name;
    }
    static final class Overview{
        String arm="Unknown";boolean dvr,historyAvailable=true;final List<History> events=new ArrayList<>();
        final EventStats stats=new EventStats();
    }
    Overview overview(boolean localTime)throws Exception{
        java.time.ZoneId zone=EventTimestamp.zone(localTime);
        Overview result=new Overview();
        JSONObject account=get(API+"/authuser",true),user=account.optJSONObject("u");
        JSONArray systems=user==null?null:user.optJSONArray("system");
        if(systems==null)throw new Exception("No compatible panels.");
        Set<String> states=new HashSet<>();
        for(int i=0;i<systems.length();i++){
            JSONObject entry=systems.optJSONObject(i);if(entry==null)continue;
            String panel=entry.optString("panid","");if(!panel.matches("[0-9]+"))continue;
            JSONObject sys=get(API+"/systems/"+panel+"?includerules=false",true).optJSONObject("system");
            if(sys==null){result.historyAvailable=false;result.stats.historyFailures++;continue;}
            JSONArray services=sys.optJSONArray("srvs");
            if(services!=null)for(int j=0;j<services.length();j++){
                JSONObject service=services.optJSONObject(j);
                if(service!=null&&"SPMO_DVR".equals(service.optString("t"))&&!service.optString("exid").isEmpty())result.dvr=true;
            }
            JSONArray partitions=sys.optJSONArray("par");
            Map<String,String> cameraNames=new HashMap<>();
            if(partitions!=null)for(int j=0;j<partitions.length();j++){
                JSONObject partition=partitions.optJSONObject(j);if(partition==null)continue;
                states.add(SecurityPolicy.arm(partition.optInt("s",-1)));
                JSONArray devices=partition.optJSONArray("d");if(devices==null)continue;
                for(int k=0;k<devices.length();k++){
                    JSONObject d=devices.optJSONObject(k);if(d==null||d.optBoolean("cpri",false)||!(d.has("ciu")||d.has("cius")))continue;
                    String id=d.optString("_id",""),name=d.optString("n","").trim();
                    if(id.matches("[0-9]+")&&!name.isEmpty())cameraNames.put(id,name);
                }
            }
            JSONArray history;
            try{
                history=get(API+"/"+panel+"/1/history?lim=100",true).optJSONArray("his");
                if(history==null)history=get(API+"/"+panel+"/1/history?lim=30",true).optJSONArray("his");
            }catch(Exception e){
                try{history=get(API+"/"+panel+"/1/history?lim=30",true).optJSONArray("his");}
                catch(Exception fallback){result.historyAvailable=false;result.stats.historyFailures++;continue;}
            }
            if(history==null){result.historyAvailable=false;result.stats.historyFailures++;continue;}
            result.stats.historyResponses++;
            for(int j=0;j<history.length();j++){
                JSONObject event=history.optJSONObject(j);result.stats.inspect(event);if(event==null){result.stats.unknown++;continue;}
                long time=eventTime(event,zone);
                String icon=event.optString("icon",""),kind=SecurityPolicy.kind(icon,event.optString("me",""));
                result.stats.inspectTime(event,time,kind,zone);
                if(time<=0){result.stats.invalidTime++;continue;}
                if(kind==null){
                    if("armed_stay".equals(icon))kind="System armed stay";
                    else if("armed_away".equals(icon))kind="System armed away";
                    else if("disarmed".equals(icon))kind="System disarmed";
                    else {result.stats.unrecognized(event,time);continue;}
                }
                result.stats.recognized(kind,time);
                if(!kind.startsWith("System "))result.stats.recordingFields.inspect(event,kind);
                String camera=eventDevice(event),device=event.optString("did","");
                if(!kind.startsWith("System ")){
                    JSONObject context=event.optJSONObject("pnlctx");
                    if(device.isEmpty()&&context!=null)device=context.optString("did","");
                    if(cameraNames.containsKey(device))camera=cameraNames.get(device);
                    else if(device.isEmpty()&&!camera.isEmpty()){
                        String matched="";
                        for(Map.Entry<String,String> entryName:cameraNames.entrySet())if(camera.equalsIgnoreCase(entryName.getValue())){
                            if(!matched.isEmpty()){matched="";break;}matched=entryName.getKey();
                        }
                        device=matched;
                    }
                    if(!cameraNames.containsKey(device))result.stats.unmatched++;
                }
                result.events.add(new History(kind,camera,time,panel,device,kind.startsWith("System ")?"":EventClip.suppliedClip(event),kind.startsWith("System ")?"":EventClip.value(event,"thu"),EventClip.value(event,"storage_provider"),EventClip.signatureShape(EventClip.value(event,"clpt")),EventClip.signatureShape(EventClip.value(event,"hdt")),event.optString("_id","")));
            }
        }
        if(states.size()==1)result.arm=states.iterator().next();
        else if(states.size()>1)result.arm="Multiple alarm states";
        result.events.sort((a,b)->Long.compare(b.time,a.time));
        if(result.events.size()>100)result.events.subList(100,result.events.size()).clear();
        return result;
    }
    String resolveHistoryClip(History event)throws Exception{return resolveHistoryClip(event,message->{});}
    String resolveHistoryClip(History event,java.util.function.Consumer<String> timing)throws Exception{
        long start=android.os.SystemClock.elapsedRealtime();
        if(!recordingCameraAllowed(event))throw new java.io.IOException("Camera authorization or privacy check failed");
        timing.accept("Camera permission check: "+(android.os.SystemClock.elapsedRealtime()-start)+" ms");
        timing.accept("Recording source: "+(EventClip.trusted(event.clip)!=null?"Supplied media URL":"Legacy history lookup")+" · History ID length: "+(event.historyId==null?0:event.historyId.length())+" · Thumbnail reference: "+(event.thumbnail!=null&&!event.thumbnail.isEmpty()?"present":"absent"));
        if(EventClip.trusted(event.clip)!=null)return event.clip;
        if(!HistoryClipApi.validId(event.historyId))throw new java.io.IOException("History identifier unavailable");
        long linkStart=android.os.SystemClock.elapsedRealtime();
        try{return HistoryClipApi.resolve(token,event.historyId);}
        catch(java.io.IOException e){
            if(!"Clip gRPC: UNIMPLEMENTED".equals(e.getMessage()))throw e;
            // The public Beam schema explicitly documents this legacy read-only route.
            // Do not reconstruct a media URL from a token or send credentials to storage.
            JSONObject response=get(API+"/token/"+event.historyId,true);
            for(String field:new String[]{"clip_url","clipUrl","url"}){
                String url=response.optString(field,"");
                if(EventClip.trusted(url)!=null)return url;
            }
            throw new java.io.IOException("Legacy clip service returned no supported URL");
        }finally{timing.accept("Clip service: "+(android.os.SystemClock.elapsedRealtime()-linkStart)+" ms");}
    }
    Set<String> recordingCamerasAllowed(List<History> events)throws Exception{
        Set<String> requested=new HashSet<>(),allowed=new HashSet<>(),panels=new HashSet<>();
        for(History e:events)if(e.panel.matches("[0-9]+")&&e.device.matches("[0-9]+")){requested.add(e.panel+":"+e.device);panels.add(e.panel);}
        if(panels.isEmpty())return allowed;
        JSONObject account=get(API+"/authuser",true).optJSONObject("u");JSONArray systems=account==null?null:account.optJSONArray("system");
        if(systems==null)return allowed;
        for(int i=0;i<systems.length();i++){
            JSONObject s=systems.optJSONObject(i);if(s==null)continue;
            String panel=s.optString("panid");if(!panels.remove(panel))continue;
            JSONObject sys=get(API+"/systems/"+panel+"?includerules=false",true).optJSONObject("system");JSONArray parts=sys==null?null:sys.optJSONArray("par");
            if(parts==null)continue;
            for(int j=0;j<parts.length();j++){JSONObject part=parts.optJSONObject(j);JSONArray devices=part==null?null:part.optJSONArray("d");if(devices==null)continue;
                for(int k=0;k<devices.length();k++){JSONObject d=devices.optJSONObject(k);if(d==null||d.optBoolean("cpri",false)||!(d.has("ciu")||d.has("cius")))continue;
                    String key=panel+":"+d.optString("_id");if(requested.contains(key))allowed.add(key);}
            }
        }
        return allowed;
    }
    boolean recordingCameraAllowed(History event)throws Exception{
        if(!event.panel.matches("[0-9]+")||!event.device.matches("[0-9]+"))return false;
        JSONObject account=get(API+"/authuser",true).optJSONObject("u");JSONArray systems=account==null?null:account.optJSONArray("system");boolean permitted=false;
        if(systems!=null)for(int i=0;i<systems.length();i++){JSONObject s=systems.optJSONObject(i);if(s!=null&&event.panel.equals(s.optString("panid")))permitted=true;}
        if(!permitted)return false;
        JSONObject sys=get(API+"/systems/"+event.panel+"?includerules=false",true).optJSONObject("system");JSONArray parts=sys==null?null:sys.optJSONArray("par");
        if(parts!=null)for(int i=0;i<parts.length();i++){JSONObject part=parts.optJSONObject(i);JSONArray devices=part==null?null:part.optJSONArray("d");if(devices==null)continue;
            for(int j=0;j<devices.length();j++){JSONObject d=devices.optJSONObject(j);if(d!=null&&event.device.equals(d.optString("_id"))&&!d.optBoolean("cpri",false)&&(d.has("ciu")||d.has("cius")))return true;}}
        return false;
    }
    static final class Alert {
        final String key,camera,kind,arm;
        final long time;
        History history;
        Alert(String key,String camera,String kind,String arm,long time){
            this.key=key;this.camera=camera;this.kind=kind;this.arm=arm;this.time=time;
        }
    }
    RealtimeSubscriber.Config realtimeConfig()throws Exception{
        JSONObject account=get(API+"/authuser",true),user=account.optJSONObject("u");
        if(user==null)throw new Exception("Account subscription unavailable.");
        String channel=user.optString("mbc",""),id=user.optString("_id","");
        if(!channel.matches("[A-Za-z0-9_-]{1,180}")||!id.matches("[A-Za-z0-9_-]{1,85}"))throw new Exception("Account subscription unavailable.");
        Set<String> panels=new HashSet<>();
        JSONArray systems=user.optJSONArray("system");
        if(systems!=null)for(int i=0;i<systems.length();i++){
            JSONObject system=systems.optJSONObject(i);
            if(system!=null&&RealtimeSubscriber.numericId(system.optString("panid")))panels.add(system.optString("panid"));
        }
        if(panels.isEmpty())throw new Exception("No authorized panels.");
        return new RealtimeSubscriber.Config("PlatformChannel#"+channel,"pn-"+id.toUpperCase(Locale.ROOT),panels);
    }
    Alert realtimeDoorbell(RealtimeSubscriber.Config config,RealtimeSubscriber.Ding ding)throws Exception{
        if(!config.panels.contains(ding.panel)||!RealtimeSubscriber.numericId(ding.partition)||!RealtimeSubscriber.numericId(ding.device))return null;
        if(!RealtimeSubscriber.fresh(ding.time,System.currentTimeMillis()))return null;
        JSONObject system=get(API+"/systems/"+ding.panel+"?includerules=false",true).optJSONObject("system");
        JSONArray partitions=system==null?null:system.optJSONArray("par");
        if(partitions==null)return null;
        for(int i=0;i<partitions.length();i++){
            JSONObject partition=partitions.optJSONObject(i);
            if(partition==null||!ding.partition.equals(partition.optString("parid")))continue;
            String arm=SecurityPolicy.arm(partition.optInt("s",-1));
            if("Unknown".equals(arm))return null;
            JSONArray devices=partition.optJSONArray("d");
            if(devices==null)continue;
            for(int j=0;j<devices.length();j++){
                JSONObject d=devices.optJSONObject(j);
                if(d==null||!ding.device.equals(d.optString("_id"))||d.optBoolean("cpri",false)||!(d.has("ciu")||d.has("cius")))continue;
                String name=d.optString("n","").trim();
                if(name.isEmpty()||!RealtimeSubscriber.fresh(ding.time,System.currentTimeMillis()))return null;
                return new Alert(ding.panel+":"+ding.time+":"+name.toLowerCase(Locale.ROOT)+":Doorbell pressed",name,"Doorbell pressed",arm,ding.time);
            }
        }
        return null;
    }
    static final class AlertBatch {
        final Map<String,String> cameraArms=new HashMap<>();
        final List<Alert> events=new ArrayList<>();
        final EventStats stats=new EventStats();
    }
    AlertBatch alerts(boolean localTime) throws Exception {
        java.time.ZoneId zone=EventTimestamp.zone(localTime);
        JSONObject account=get(API+"/authuser",true);
        JSONObject user=account.optJSONObject("u");
        JSONArray systems=user==null?null:user.optJSONArray("system");
        if(systems==null)throw new Exception("No compatible panels.");
        AlertBatch batch=new AlertBatch();
        for(int i=0;i<systems.length();i++){
            JSONObject summary=systems.optJSONObject(i);
            if(summary==null)continue;
            String panel=summary.optString("panid","");
            if(!panel.matches("[0-9]+"))continue;
            JSONObject sys=get(API+"/systems/"+panel+"?includerules=false",true).optJSONObject("system");
            JSONArray partitions=sys==null?null:sys.optJSONArray("par");
            if(partitions==null){batch.stats.historyFailures++;continue;}
            java.util.Map<String,String> names=new java.util.HashMap<>();
            java.util.Map<String,String> arms=new java.util.HashMap<>();
            for(int j=0;j<partitions.length();j++){
                JSONObject partition=partitions.optJSONObject(j);
                if(partition==null)continue;
                String arm=SecurityPolicy.arm(partition.optInt("s",-1));
                JSONArray devices=partition.optJSONArray("d");
                if(devices==null)continue;
                for(int k=0;k<devices.length();k++){
                    JSONObject d=devices.optJSONObject(k);
                    if(d==null||d.optBoolean("cpri",false)||!(d.has("ciu")||d.has("cius")))continue;
                    String name=d.optString("n","").trim();
                    if(!name.isEmpty()){names.put(name.toLowerCase(Locale.ROOT),name);arms.put(name.toLowerCase(Locale.ROOT),arm);batch.cameraArms.put(panel+":"+d.optString("_id",String.valueOf(k)),arm);}
                }
            }
            JSONArray list;
            try{list=get(API+"/"+panel+"/1/history?lim=30",true).optJSONArray("his");}
            catch(Exception e){if(AlertTiming.rateLimited(e))throw e;batch.stats.historyFailures++;continue;}
            if(list==null){batch.stats.historyFailures++;continue;}
            batch.stats.historyResponses++;
            for(int j=0;j<list.length();j++){
                JSONObject event=list.optJSONObject(j);batch.stats.inspect(event);
                if(event==null){batch.stats.unknown++;continue;}
                long time=eventTime(event,zone);
                String kind=SecurityPolicy.kind(event.optString("icon",""),event.optString("me",""));
                batch.stats.inspectTime(event,time,kind,zone);
                if(time<=0){batch.stats.invalidTime++;continue;}
                if(kind==null){batch.stats.unrecognized(event,time);continue;}
                batch.stats.recognized(kind,time);
                batch.stats.recordingFields.inspect(event,kind);
                String device=eventDevice(event).toLowerCase(Locale.ROOT);
                String name=names.get(device);
                if(name==null){batch.stats.unmatched++;continue;}
                long now=System.currentTimeMillis();
                if(time>now+5000){batch.stats.future++;continue;}
                if(now-time>300000L){batch.stats.tooOld++;continue;}
                Alert alert=new Alert(panel+":"+time+":"+device+":"+kind,name,kind,arms.get(device),time);
                alert.history=new History(kind,name,time,panel,event.optString("did",""),EventClip.suppliedClip(event),EventClip.value(event,"thu"),EventClip.value(event,"storage_provider"),EventClip.signatureShape(EventClip.value(event,"clpt")),EventClip.signatureShape(EventClip.value(event,"hdt")),event.optString("_id",""));
                batch.events.add(alert);
            }
        }
        return batch;
    }
    void clear() {
        http.dispatcher().cancelAll();
        token=null; refreshToken=null; accessUntil=0; username=null; password=null; verifier=null; state=null; mfaType=null;
        cookies.clear();
    }
}

package com.gathin.cameratest;

import java.util.*;
import org.json.JSONObject;
import org.json.JSONArray;

final class RecordingFields {
    private static final Set<String> MEDIA=new HashSet<>(Arrays.asList(
        "clip","clips","clipid","clip_id","video","videos","videoid","video_id","recording","recordings","recordingid","recording_id",
        "media","mediaid","media_id","thumbnail","thumbnailurl","thumbnail_url","image","imageurl","image_url",
        "playback","playbackurl","playback_url","stream","streamurl","stream_url","url","uri","href","duration","durationms","duration_ms",
        "start","end","starttime","endtime","start_time","end_time","eventid","event_id","id","_id","eid","vid","cid","rid",
        "recordingurl","recording_url","clipurl","clip_url","video_url","videourl","downloadurl","download_url","hls","playlist",
        "clu","clen","clpt","thu","storage_provider","detection_event_id","did","edat","recordingavailable","hasrecording","hasvideo","hasclip","has_video","has_clip","has_recording","md","meta","metadata","data","pnlctx"));
    private final Map<String,Integer> kinds=new TreeMap<>();
    private final Map<String,Integer> fields=new TreeMap<>();
    private final Map<String,Integer> additional=new TreeMap<>();
    private final Map<String,Integer> identifierPresence=new TreeMap<>();
    private final Map<String,Set<String>> fieldsByKind=new TreeMap<>();
    private final Map<String,Integer> clipShapes=new TreeMap<>(),thumbnailShapes=new TreeMap<>(),providers=new TreeMap<>();
    private final Map<String,Integer> clipTypes=new TreeMap<>(),lengthRanges=new TreeMap<>(),nested=new TreeMap<>(),nestedReferences=new TreeMap<>();
    private final Map<String,Integer> serviceDomains=new TreeMap<>(),providerLabels=new TreeMap<>(),typeLabels=new TreeMap<>(),hdReferenceShapes=new TreeMap<>(),thumbnailRelations=new TreeMap<>();
    private final Map<String,Integer> thumbnailAuth=new TreeMap<>(),clipAuth=new TreeMap<>(),hdAuth=new TreeMap<>(),directSources=new TreeMap<>();
    private int events,unknownFields,emptyEventData,nonemptyEventData;
    private static String shortLabel(String raw){
        String s=raw.trim();
        if(s.isEmpty())return "Empty";
        if(s.length()>32||!s.matches("[A-Za-z][A-Za-z _-]{0,31}")||s.toLowerCase(Locale.ROOT).matches(".*(secret|token|password|credential|bearer|signature|session|authorization).*"))return "Non-enum value withheld";
        return s;
    }
    private static String serviceDomain(String raw){
        okhttp3.HttpUrl url=okhttp3.HttpUrl.parse(raw);
        if(url==null||!url.isHttps())return "No HTTPS domain";
        String domain=url.topPrivateDomain();
        return domain==null?"Non-public or unavailable domain":domain;
    }
    private static String thumbnailRelation(String clip,String thumbnail){
        if(clip.isEmpty())return "No clip reference";
        okhttp3.HttpUrl url=okhttp3.HttpUrl.parse(thumbnail);
        if(url==null||!url.isHttps())return "No HTTPS thumbnail";
        if(!clip.matches("[A-Za-z0-9_.-]{1,240}"))return "Clip not a simple filename";
        String file=clip.toLowerCase(Locale.ROOT);
        String stem=file.endsWith(".mp4")?file.substring(0,file.length()-4):file;
        if(stem.length()<8)return "Filename stem too short";
        for(String segment:url.pathSegments()){
            String s=segment.toLowerCase(Locale.ROOT);
            if(s.equals(file))return "Exact clip filename in thumbnail path";
            if(s.startsWith(stem+"." )||s.equals(stem))return "Matching filename stem";
        }
        return "No exact filename relationship";
    }
    private static String clipType(String raw){
        String s=raw.toLowerCase(Locale.ROOT).trim();
        if(s.isEmpty())return "Empty";
        if(s.matches("mp4|video/mp4|hls|m3u8|video|event|motion|doorbell|person|cloud|edge|local|dvr"))return s;
        return "Other type";
    }
    private static String lengthRange(Object raw){
        if(!(raw instanceof Number))return "Missing or not numeric";
        double n=((Number)raw).doubleValue();
        if(!Double.isFinite(n)||n<0)return "Invalid";
        if(n==0)return "Zero";
        if(n<=60)return "1–60";
        if(n<=600)return "61–600";
        if(n<=60000)return "601–60000";
        return "Above 60000";
    }
    private static boolean safeKey(String key){
        return key.matches("[a-z_][a-z0-9_]{0,31}")&&!key.matches(".*(password|passwd|secret|token|cookie|credential|authorization|email|username|apikey|api_key|session|signature|signed|bearer|private_key).*");
    }
    private static boolean referenceKey(String key){
        return key.matches(".*(clip|video|record|playback|media|stream|thumbnail|url|uri|path|file|playlist|storage|provider).*")||Arrays.asList("clu","thu","clpt","hdt").contains(key);
    }
    private static String type(Object v){
        return v instanceof JSONObject?"object":v instanceof JSONArray?"array":v instanceof String?"text":v instanceof Number?"number":v instanceof Boolean?"boolean":"null";
    }
    private void inspectEventData(Object value,String prefix,int depth,int[] budget){
        if(depth>4||budget[0]>=100)return;
        if(value instanceof JSONObject){
            JSONObject object=(JSONObject)value;Iterator<String> keys=object.keys();
            while(keys.hasNext()&&budget[0]<100){
                String original=keys.next(),key=original.toLowerCase(Locale.ROOT);budget[0]++;
                if(!safeKey(key))continue;
                Object v=object.opt(original);String path=prefix+"."+key;
                if(nested.size()<100||nested.containsKey(path+" ("+type(v)+")"))count(nested,path+" ("+type(v)+")");
                if(v instanceof String&&referenceKey(key)){
                    String shape=EventClip.shape(((String)v).trim());
                    if(nestedReferences.size()<80||nestedReferences.containsKey(path+" = "+shape))count(nestedReferences,path+" = "+shape);
                }
                inspectEventData(v,path,depth+1,budget);
            }
        }else if(value instanceof JSONArray){
            JSONArray a=(JSONArray)value;
            for(int i=0;i<Math.min(a.length(),5)&&budget[0]<100;i++){budget[0]++;inspectEventData(a.opt(i),prefix+"[]",depth+1,budget);}
        }
    }
    private void appendCounts(StringBuilder b,String heading,Map<String,Integer> counts){
        b.append("\n").append(heading).append(":\n");
        if(counts.isEmpty())b.append("None\n");
        else for(Map.Entry<String,Integer> e:counts.entrySet())b.append(e.getKey()).append(": ").append(e.getValue()).append("\n");
    }
    private static void count(Map<String,Integer> map,String key){map.put(key,map.getOrDefault(key,0)+1);}
    void inspect(JSONObject event,String kind){
        events++;kinds.put(kind,kinds.getOrDefault(kind,0)+1);
        count(clipShapes,EventClip.shape(EventClip.value(event,"clu")));
        count(thumbnailShapes,EventClip.shape(EventClip.value(event,"thu")));
        count(providers,EventClip.provider(EventClip.value(event,"storage_provider")));
        count(clipTypes,clipType(EventClip.value(event,"clpt")));
        count(lengthRanges,lengthRange(event.opt("clen")));
        String thumbnail=EventClip.value(event,"thu"),clip=EventClip.value(event,"clu");
        count(serviceDomains,serviceDomain(thumbnail));
        count(providerLabels,shortLabel(EventClip.value(event,"storage_provider")));
        count(typeLabels,shortLabel(EventClip.value(event,"clpt")));
        count(hdReferenceShapes,EventClip.shape(EventClip.value(event,"hdt")));
        count(thumbnailRelations,thumbnailRelation(clip,thumbnail));
        count(thumbnailAuth,EventClip.signatureShape(thumbnail));
        count(clipAuth,EventClip.signatureShape(EventClip.value(event,"clpt")));
        count(hdAuth,EventClip.signatureShape(EventClip.value(event,"hdt")));
        count(directSources,EventClip.trusted(EventClip.suppliedClip(event))!=null?"Explicit compatible clip address":"No explicit compatible clip address");
        JSONObject edat=event.optJSONObject("edat");
        if(edat==null||edat.length()==0)emptyEventData++;
        else{nonemptyEventData++;inspectEventData(edat,"edat",0,new int[]{0});}
        if(event.has("_id")&&!event.isNull("_id"))identifierPresence.put(kind,identifierPresence.getOrDefault(kind,0)+1);
        walk(event,"",0,new int[]{0},kind);
    }
    private void walk(JSONObject object,String prefix,int depth,int[] count,String kind){
        if(object==null||depth>3||count[0]>=100)return;
        Iterator<String> keys=object.keys();
        while(keys.hasNext()&&count[0]<100){
            String key=keys.next();count[0]++;
            String normalized=key.toLowerCase(Locale.ROOT);
            boolean candidate=MEDIA.contains(normalized);
            if(!candidate&&Arrays.asList("ts","icon","me","dn").contains(normalized))continue;
            if(!candidate)unknownFields++;
            if(!normalized.matches("[a-z_][a-z0-9_]{0,31}")||normalized.matches(".*(password|passwd|secret|token|cookie|credential|authorization|email|username|apikey|api_key|session).*"))continue;
            Object value=object.opt(key);
            String type=value instanceof JSONObject?"object":value instanceof JSONArray?"array":value instanceof String?"text":value instanceof Number?"number":value instanceof Boolean?"boolean":"null";
            String path=prefix+normalized+" ("+type+")";
            if(candidate)fields.put(path,fields.getOrDefault(path,0)+1);
            else if(depth==0&&additional.size()<80)additional.put(path,additional.getOrDefault(path,0)+1);
            if(depth==0)fieldsByKind.computeIfAbsent(kind,k->new TreeSet<>()).add(path);
            if(candidate&&value instanceof JSONObject)walk((JSONObject)value,prefix+normalized+".",depth+1,count,kind);
            else if(candidate&&value instanceof JSONArray){
                JSONArray array=(JSONArray)value;
                for(int i=0;i<Math.min(array.length(),3)&&count[0]<100;i++)walk(array.optJSONObject(i),prefix+normalized+"[].",depth+1,count,kind);
            }
        }
    }
    String retrievalReport(){
        StringBuilder b=new StringBuilder("Recording retrieval investigation (v0.32)\nEvents inspected: ").append(events).append("\nEvent types: ").append(kinds);
        appendCounts(b,"Thumbnail authorization format",thumbnailAuth);
        appendCounts(b,"clpt authorization format",clipAuth);
        appendCounts(b,"hdt authorization format",hdAuth);
        appendCounts(b,"Direct clip sources",directSources);
        appendCounts(b,"Thumbnail public service domain (no subdomain or path)",serviceDomains);
        appendCounts(b,"Storage provider labels",providerLabels);
        appendCounts(b,"Clip type labels",typeLabels);
        appendCounts(b,"HD reference field shapes (hdt)",hdReferenceShapes);
        appendCounts(b,"Thumbnail and clip filename relationship",thumbnailRelations);
        appendCounts(b,"Clip reference shapes",clipShapes);
        appendCounts(b,"Thumbnail reference shapes",thumbnailShapes);
        appendCounts(b,"Storage categories",providers);
        appendCounts(b,"Recognized clip type labels",clipTypes);
        appendCounts(b,"Clip length ranges (units not established)",lengthRanges);
        b.append("\nEvent data objects: nonempty ").append(nonemptyEventData).append(" · empty or absent ").append(emptyEventData).append("\n");
        appendCounts(b,"Nested event data field names and types",nested);
        appendCounts(b,"Nested media reference shapes",nestedReferences);
        return b.append("\nRead-only metadata inspection. Only short provider/type labels and registrable thumbnail domains are displayed; no full URLs, paths, queries, IDs, filenames, credentials or video. No guessed endpoints are contacted. A reference does not establish recording access.").toString();
    }
    String report(){
        StringBuilder b=new StringBuilder("Recognized camera events inspected: ").append(events).append("\nEvent types: ").append(kinds)
            .append("\n\nPotential recording-related field names and types (counts):\n");
        if(fields.isEmpty())b.append("None of the known candidate fields were returned.\n");
        else for(Map.Entry<String,Integer> item:fields.entrySet())b.append(item.getKey()).append(": ").append(item.getValue()).append("\n");
        b.append("\n\nClip reference shapes (no values): ").append(clipShapes)
            .append("\nThumbnail reference shapes: ").append(thumbnailShapes).append("\nStorage categories: ").append(providers);
        b.append("\nEvents containing an identifier (values hidden): ").append(identifierPresence);
        b.append("\n\nAdditional top-level field names and types:\n");
        if(additional.isEmpty())b.append("None to display.\n");
        else for(Map.Entry<String,Integer> item:additional.entrySet())b.append(item.getKey()).append(": ").append(item.getValue()).append("\n");
        b.append("\nTop-level field presence by event type:\n");
        for(Map.Entry<String,Set<String>> item:fieldsByKind.entrySet())b.append(item.getKey()).append(": ").append(item.getValue()).append("\n");
        return b.append("\nOther field occurrences (including filtered fields): ").append(unknownFields)
            .append("\n\nThis report checks only the existing panel history response. A field is not proof of playback support. No field values, URLs, tokens, account IDs or recordings are shown or saved.").toString();
    }
}

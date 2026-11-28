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
        "recordingavailable","hasrecording","hasvideo","hasclip","has_video","has_clip","has_recording","md","meta","metadata","data","pnlctx"));
    private final Map<String,Integer> kinds=new TreeMap<>();
    private final Map<String,Integer> fields=new TreeMap<>();
    private int events,unknownFields;
    void inspect(JSONObject event,String kind){
        events++;kinds.put(kind,kinds.getOrDefault(kind,0)+1);
        walk(event,"",0,new int[]{0});
    }
    private void walk(JSONObject object,String prefix,int depth,int[] count){
        if(object==null||depth>3||count[0]>=100)return;
        Iterator<String> keys=object.keys();
        while(keys.hasNext()&&count[0]<100){
            String key=keys.next();count[0]++;
            String normalized=key.toLowerCase(Locale.ROOT);
            if(!MEDIA.contains(normalized)){
                if(!Arrays.asList("ts","icon","me","dn").contains(normalized))unknownFields++;
                continue;
            }
            Object value=object.opt(key);
            String type=value instanceof JSONObject?"object":value instanceof JSONArray?"array":value instanceof String?"text":value instanceof Number?"number":value instanceof Boolean?"boolean":"null";
            String path=prefix+normalized+" ("+type+")";
            fields.put(path,fields.getOrDefault(path,0)+1);
            if(value instanceof JSONObject)walk((JSONObject)value,prefix+normalized+".",depth+1,count);
            else if(value instanceof JSONArray){
                JSONArray array=(JSONArray)value;
                for(int i=0;i<Math.min(array.length(),3)&&count[0]<100;i++)walk(array.optJSONObject(i),prefix+normalized+"[].",depth+1,count);
            }
        }
    }
    String report(){
        StringBuilder b=new StringBuilder("Recognized camera events inspected: ").append(events).append("\nEvent types: ").append(kinds)
            .append("\n\nPotential recording-related field names and types (counts):\n");
        if(fields.isEmpty())b.append("None of the known candidate fields were returned.\n");
        else for(Map.Entry<String,Integer> item:fields.entrySet())b.append(item.getKey()).append(": ").append(item.getValue()).append("\n");
        return b.append("\nOther field occurrences (not displayed): ").append(unknownFields)
            .append("\n\nThis report checks only the existing panel history response. A field is not proof of playback support. No field values, URLs, tokens, account IDs or recordings are shown or saved.").toString();
    }
}

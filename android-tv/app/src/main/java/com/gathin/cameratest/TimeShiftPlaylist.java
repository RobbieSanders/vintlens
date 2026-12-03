package com.gathin.cameratest;

import java.util.*;
import java.util.regex.*;

final class TimeShiftPlaylist {
    private static final Pattern NAME=Pattern.compile("segment-([0-9]{1,12})\\.ts");
    static final class Segment {
        final long sequence,durationMs;
        final String name;
        Segment(long sequence,long durationMs,String name){this.sequence=sequence;this.durationMs=durationMs;this.name=name;}
    }
    final List<Segment> segments;
    final long durationMs;
    final long firstSequence,lastSequence;
    private TimeShiftPlaylist(List<Segment> segments){
        this.segments=Collections.unmodifiableList(new ArrayList<>(segments));
        long duration=0;for(Segment s:segments)duration+=s.durationMs;
        durationMs=duration;
        firstSequence=segments.isEmpty()?-1:segments.get(0).sequence;
        lastSequence=segments.isEmpty()?-1:segments.get(segments.size()-1).sequence;
    }
    static TimeShiftPlaylist parse(String input,int maxSegments){
        ArrayList<Segment> entries=new ArrayList<>();
        if(input==null||input.length()>65536||!input.startsWith("#EXTM3U"))return new TimeShiftPlaylist(entries);
        long duration=0;
        for(String raw:input.split("\\r?\\n")){
            String line=raw.trim();
            if(line.startsWith("#EXTINF:")){
                try{String value=line.substring(8).split(",",2)[0];double seconds=Double.parseDouble(value);duration=seconds>0&&seconds<=60?Math.round(seconds*1000):0;}
                catch(RuntimeException e){duration=0;}
            }else if(!line.isEmpty()&&!line.startsWith("#")){
                Matcher m=NAME.matcher(line);
                if(m.matches()&&duration>0){
                    long sequence=Long.parseLong(m.group(1));
                    if(!entries.isEmpty()&&sequence!=entries.get(entries.size()-1).sequence+1){entries.clear();}
                    entries.add(new Segment(sequence,duration,line));
                }
                duration=0;
            }
        }
        if(entries.size()>maxSegments)entries=new ArrayList<>(entries.subList(entries.size()-maxSegments,entries.size()));
        return new TimeShiftPlaylist(entries);
    }
    static long sequenceOf(String name){Matcher m=NAME.matcher(name);return m.matches()?Long.parseLong(m.group(1)):-1;}
    TimeShiftPlaylist retainSuffix(long maxDuration,long maxBytes,java.util.function.ToLongFunction<String> size){
        long duration=0,bytes=0;int first=segments.size();
        for(int i=segments.size()-1;i>=0;i--){Segment seg=segments.get(i);long length=size.applyAsLong(seg.name);if(length<=0||length>maxBytes-bytes||seg.durationMs>maxDuration-duration)break;bytes+=length;duration+=seg.durationMs;first=i;}
        return new TimeShiftPlaylist(segments.subList(first,segments.size()));
    }
    String manifest(){return manifest(0);}
    String manifest(long startWallTime){
        if(segments.isEmpty())return "";
        long target=1;
        for(Segment s:segments)target=Math.max(target,(s.durationMs+999)/1000);
        StringBuilder b=new StringBuilder("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:").append(target)
            .append("\n#EXT-X-MEDIA-SEQUENCE:").append(firstSequence).append("\n");
        if(startWallTime>0)b.append("#EXT-X-PROGRAM-DATE-TIME:").append(java.time.Instant.ofEpochMilli(startWallTime)).append("\n");
        for(Segment s:segments)b.append(String.format(Locale.US,"#EXTINF:%.3f,\n%s\n",s.durationMs/1000d,s.name));
        return b.toString();
    }
}

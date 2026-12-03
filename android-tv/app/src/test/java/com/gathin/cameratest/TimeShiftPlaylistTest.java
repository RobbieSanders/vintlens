package com.gathin.cameratest;
import org.junit.Test;
import static org.junit.Assert.*;
public class TimeShiftPlaylistTest {
    @Test public void normalizesLiveSequenceAndDropsEndMarker(){
        TimeShiftPlaylist p=TimeShiftPlaylist.parse("#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:10,\nsegment-00000041.ts\n#EXTINF:9.5,\nsegment-00000042.ts\n#EXT-X-ENDLIST\n",30);
        assertEquals(41,p.firstSequence);assertEquals(42,p.lastSequence);assertEquals(19500,p.durationMs);
        assertTrue(p.manifest().contains("#EXT-X-MEDIA-SEQUENCE:41"));assertFalse(p.manifest().contains("ENDLIST"));
    }
    @Test public void rejectsNonLocalPathsAndKeepsNewestRun(){
        TimeShiftPlaylist p=TimeShiftPlaylist.parse("#EXTM3U\n#EXTINF:10,\n../segment-0001.ts\n#EXTINF:10,\nsegment-00000007.ts\n#EXTINF:10,\nsegment-00000009.ts\n#EXTINF:11,\nsegment-00000010.ts\n",1);
        assertEquals(10,p.firstSequence);assertEquals(11000,p.durationMs);assertEquals(1,p.segments.size());
    }
    @Test public void retentionKeepsNewestContiguousSegmentsWithinBudget(){
        TimeShiftPlaylist p=TimeShiftPlaylist.parse("#EXTM3U\n#EXTINF:5,\nsegment-00000001.ts\n#EXTINF:5,\nsegment-00000002.ts\n#EXTINF:5,\nsegment-00000003.ts\n",10);
        TimeShiftPlaylist v=p.retainSuffix(15000,20,name->10);
        assertEquals(2,v.firstSequence);assertEquals(3,v.lastSequence);assertEquals(10000,v.durationMs);
        assertEquals(1,p.retainSuffix(5000,100,name->10).segments.size());
        assertEquals(1,p.retainSuffix(15000,100,name->name.contains("00000002")?0:10).segments.size());
    }
}

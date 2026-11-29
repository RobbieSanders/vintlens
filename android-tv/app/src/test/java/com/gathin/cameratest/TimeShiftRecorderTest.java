package com.gathin.cameratest;
import org.junit.Test;
import static org.junit.Assert.*;
public class TimeShiftRecorderTest {
    @Test public void duplicateOutputUsesOneDisplayAndOneRollingBuffer(){
        String output=TimeShiftRecorder.outputOption("/data/cache/timeshift/sample",60);
        assertTrue(output.startsWith(":sout=#duplicate{dst=display,dst=std{"));
        assertTrue(output.contains("numsegs=60"));
        assertTrue(output.contains("index=/data/cache/timeshift/sample/buffer.m3u8"));
        assertTrue(output.endsWith("},select=video}"));
        assertFalse(output.contains("transcode"));
    }
    @Test(expected=IllegalArgumentException.class) public void unsafePathRejected(){
        TimeShiftRecorder.outputOption("/data/cache/a,b",60);
    }
    @Test(expected=IllegalArgumentException.class) public void invalidRetentionRejected(){
        TimeShiftRecorder.outputOption("/data/cache/sample",721);
    }
}

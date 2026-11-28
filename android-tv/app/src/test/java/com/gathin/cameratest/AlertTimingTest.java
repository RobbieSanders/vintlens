package com.gathin.cameratest;

import org.junit.Test;
import static org.junit.Assert.*;

public class AlertTimingTest {
    @Test public void pollingUsesConfiguredIntervalAndDoesNotOverlap(){
        assertEquals(15,AlertTiming.pollSeconds(null));
        assertEquals(15,AlertTiming.pollSeconds("1"));
        assertEquals(30,AlertTiming.pollSeconds("30"));
        assertEquals(60,AlertTiming.pollSeconds("60"));
        assertTrue(AlertTiming.due(-1,0,15));
        assertFalse(AlertTiming.due(1000,15999,15));
        assertTrue(AlertTiming.due(1000,16000,15));
        assertFalse(AlertTiming.due(1000,16000,30));
        assertEquals(120000L,AlertTiming.backoffMs(1));
        assertEquals(900000L,AlertTiming.backoffMs(5));
        assertTrue(AlertTiming.rateLimited(new Exception("History: HTTP 429")));
        assertFalse(AlertTiming.rateLimited(new Exception("No compatible response")));
    }
    @Test public void previewModePreservesLegacySettingAndDistinguishesFallback(){
        assertEquals(AlertTiming.LIVE,AlertTiming.previewMode(null,true));
        assertEquals(AlertTiming.TEXT,AlertTiming.previewMode(null,false));
        assertEquals(AlertTiming.RECORDING,AlertTiming.previewMode(AlertTiming.RECORDING,false));
        assertTrue(AlertTiming.hasVideo(AlertTiming.RECORDING));
        assertTrue(AlertTiming.prefersRecording(AlertTiming.RECORDING));
        assertFalse(AlertTiming.prefersRecording(AlertTiming.LIVE));
        assertFalse(AlertTiming.hasVideo(AlertTiming.TEXT));
    }
}

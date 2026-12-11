package com.gathin.cameratest;

import org.junit.Test;
import java.util.*;
import static org.junit.Assert.*;

public class SafeReportTest {
    @Test public void replacesCameraNamesAndMasksIdentifiers(){
        String text=SafeReport.sanitize("Front Door: First frame · Live monitoring Back Yard · rtsp://10.0.0.5/live · me@example.com · 192.168.1.20:554 · token abcdefghijklmnopqrstuvwxyz0123456789",Arrays.asList("Front Door","Back Yard"));
        assertFalse(text.matches("(?s).*(Front Door|Back Yard|rtsp|example\\.com|192\\.168|abcdefghijklmnop).*"));
        assertTrue(text.matches("(?s).*Camera \\d: First frame.*"));
        assertTrue(text.contains("[url]"));
        assertTrue(text.contains("[email]"));
        assertTrue(text.matches("[\\x20-\\x7e\\n\\t]*"));
        assertTrue(text.contains(" | "));
    }
    @Test public void prefsMigrationPlansRenamesAndPrefixes(){
        Set<String> keys=new HashSet<>(Arrays.asList("detectionEngine54","aiQuality52","enabled"));
        Map<String,String> moves=PrefsMigration.plan(keys,PrefsMigration.ALERT_KEYS,new String[0][]);
        assertEquals("detectionEngine",moves.get("detectionEngine54"));
        assertEquals("aiQuality",moves.get("aiQuality52"));
        assertFalse(moves.containsKey("enabled"));
        Map<String,String> prefixed=PrefsMigration.plan(new HashSet<>(Collections.singletonList("singleHD43:1:10")),new String[0][],PrefsMigration.ACTIVITY_PREFIXES);
        assertEquals("singleHD:1:10",prefixed.get("singleHD43:1:10"));
    }
}

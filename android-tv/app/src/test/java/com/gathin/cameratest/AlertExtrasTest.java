package com.gathin.cameratest;

import org.junit.Test;
import static org.junit.Assert.*;

public class AlertExtrasTest {
    @Test public void quietHoursHandleMidnightAndBoundaries(){
        assertTrue(AlertExtras.quiet(23*60,22*60,7*60));
        assertTrue(AlertExtras.quiet(6*60,22*60,7*60));
        assertFalse(AlertExtras.quiet(7*60,22*60,7*60));
        assertFalse(AlertExtras.quiet(12*60,22*60,7*60));
        assertTrue(AlertExtras.quiet(10*60,9*60,11*60));
        assertFalse(AlertExtras.quiet(11*60,9*60,11*60));
        assertTrue(AlertExtras.quiet(12*60,0,0));
    }
    @Test public void cameraPreferencesSeparatePanelsAndNormalizeName(){
        assertEquals(AlertExtras.cameraKey("1"," Front Door "),AlertExtras.cameraKey("1","front door"));
        assertNotEquals(AlertExtras.cameraKey("1","Front Door"),AlertExtras.cameraKey("2","Front Door"));
        assertEquals("12",AlertExtras.panel("12:1700000000:front door:Doorbell pressed"));
        assertEquals("",AlertExtras.panel("test"));
        assertFalse(AlertExtras.cameraKey("1","Front Door").contains("Front Door"));
    }
}

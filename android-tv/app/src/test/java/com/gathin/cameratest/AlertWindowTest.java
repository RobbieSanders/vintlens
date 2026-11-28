package com.gathin.cameratest;

import org.junit.Test;
import static org.junit.Assert.*;

public class AlertWindowTest {
    @Test public void ranksDoorbellThenLingeringThenPersonThenMotion(){
        assertTrue(AlertWindow.prefer("Doorbell pressed",1,"Person lingering",2));
        assertTrue(AlertWindow.prefer("Person lingering",1,"Person seen",2));
        assertTrue(AlertWindow.prefer("Person seen",1,"Motion detected",2));
        assertFalse(AlertWindow.prefer("Motion detected",3,"Doorbell pressed",1));
        assertTrue(AlertWindow.prefer("Person seen",3,"Person seen",2));
        assertFalse(AlertWindow.prefer("Person seen",1,"Person seen",2));
        assertFalse(AlertWindow.prefer("Unknown",3,null,0));
    }
    @Test public void suppressesRepeatsAndAllowsHigherPriorityAcrossPolls(){
        AlertWindow window=new AlertWindow();
        assertTrue(window.allows("Motion detected",1000));
        window.delivered("Motion detected",1000,180000);
        assertFalse(window.allows("Motion detected",31000));
        assertEquals(150000,window.remaining(31000));
        assertTrue(window.allows("Person seen",31000));
        window.delivered("Person seen",31000,180000);
        assertFalse(window.allows("Motion detected",61000));
        assertTrue(window.allows("Doorbell pressed",61000));
        window.delivered("Doorbell pressed",61000,180000);
        assertFalse(window.allows("Doorbell pressed",91000));
        assertFalse(window.allows("Person lingering",240999));
        assertTrue(window.allows("Person seen",241000));
    }
    @Test public void validatesDurationAndDefaultsToThreeMinutes(){
        assertEquals(180,AlertWindow.DEFAULT_SECONDS);
        assertEquals(180,AlertWindow.durationSeconds(0));
        assertEquals(15,AlertWindow.durationSeconds(15));
        assertEquals(300,AlertWindow.durationSeconds(300));
    }
}

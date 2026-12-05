package com.gathin.cameratest;
import org.junit.Test;
import static org.junit.Assert.*;
public class PersonPresenceTest {
    @Test public void alertsOnceWhilePresentAndRearmsAfterObservedAbsence(){
        PersonPresence p=new PersonPresence();
        assertTrue(p.observe(true,0));assertFalse(p.observe(true,1000));
        assertFalse(p.observe(false,2000));assertFalse(p.observe(true,3000));
        assertFalse(p.observe(false,4000));assertFalse(p.observe(false,8000));assertFalse(p.observe(false,12000));
        assertTrue(p.observe(true,13000));
    }
    @Test public void pausedCameraDoesNotCountAsObservedAbsence(){
        PersonPresence p=new PersonPresence();assertTrue(p.observe(true,0));
        p.observe(false,1000);p.pause();assertFalse(p.observe(true,60000));
    }
}

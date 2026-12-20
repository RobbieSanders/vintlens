package com.gathin.cameratest;

import org.junit.Test;
import static org.junit.Assert.*;

public class AlertWindowTest {
    @Test public void disarmedPrioritizesDoorbell(){
        assertEquals(4,AlertWindow.priority("Doorbell pressed","Disarmed"));
        assertEquals(3,AlertWindow.priority("Person lingering","Disarmed"));
        assertEquals(2,AlertWindow.priority("Person seen","Disarmed"));
        assertEquals(1,AlertWindow.priority("Motion detected","Disarmed"));
        assertTrue(AlertWindow.prefer("Doorbell pressed","Disarmed",1,"Person lingering","Disarmed",2));
    }
    @Test public void armedStayPrioritizesLingering(){
        assertEquals(4,AlertWindow.priority("Person lingering","Armed Stay"));
        assertEquals(3,AlertWindow.priority("Doorbell pressed","Armed Stay"));
        assertEquals(2,AlertWindow.priority("Person seen","Armed Stay"));
        assertEquals(1,AlertWindow.priority("Motion detected","Armed Stay"));
        assertTrue(AlertWindow.prefer("Person lingering","Armed Stay",1,"Doorbell pressed","Armed Stay",2));
    }
    @Test public void armedAwayPrioritizesPeopleOverDoorbell(){
        assertEquals(4,AlertWindow.priority("Person lingering","Armed Away"));
        assertEquals(3,AlertWindow.priority("Person seen","Armed Away"));
        assertEquals(2,AlertWindow.priority("Doorbell pressed","Armed Away"));
        assertEquals(1,AlertWindow.priority("Motion detected","Armed Away"));
        assertTrue(AlertWindow.prefer("Person seen","Armed Away",1,"Doorbell pressed","Armed Away",2));
    }
    @Test public void suppressesRepeatsAndAllowsHigherPriorityAcrossPolls(){
        AlertWindow window=new AlertWindow();
        assertTrue(window.allows("Motion detected","Armed Stay","1",1000));
        window.delivered("Motion detected","Armed Stay","1",1000,180000);
        assertFalse(window.allows("Motion detected","Armed Stay","1",31000));
        assertEquals(150000,window.remaining(31000));
        assertTrue(window.allows("Doorbell pressed","Armed Stay","1",31000));
        window.delivered("Doorbell pressed","Armed Stay","1",31000,180000);
        assertFalse(window.allows("Person seen","Armed Stay","1",61000));
        assertTrue(window.allows("Person lingering","Armed Stay","1",61000));
        window.delivered("Person lingering","Armed Stay","1",61000,180000);
        assertFalse(window.allows("Doorbell pressed","Armed Stay","1",91000));
        assertFalse(window.allows("Person lingering","Armed Stay","1",240999));
        assertTrue(window.allows("Person seen","Armed Stay","1",241000));
        window.delivered("Person seen","Armed Stay","1",241000,180000);
        assertFalse(window.allows("Person seen","Armed Stay","1",250000));
        window.clear();
        assertTrue(window.allows("Person seen","Armed Stay","1",250000));
        assertEquals(0,window.remaining(250000));
    }
    @Test public void changesPriorityWhenSamePanelChangesMode(){
        AlertWindow window=new AlertWindow();
        window.delivered("Doorbell pressed","Disarmed","1",1000,180000);
        assertFalse(window.allows("Person lingering","Disarmed","1",2000));
        assertTrue(window.allows("Person lingering","Armed Stay","1",2000));
        assertTrue(window.allows("Person seen","Armed Away","1",2000));
        assertFalse(window.allows("Doorbell pressed","Armed Stay","1",2000));
        assertFalse(window.allows("Person seen","Armed Away","2",2000));
    }
    @Test public void unknownModeAndUnknownKindFailClosed(){
        AlertWindow window=new AlertWindow();
        assertEquals(0,AlertWindow.priority("Doorbell pressed","Unknown"));
        assertEquals(0,AlertWindow.priority("Unknown","Armed Stay"));
        assertFalse(window.allows("Doorbell pressed","Unknown","1",1000));
        assertFalse(window.allows("Unknown","Armed Stay","1",1000));
        assertTrue(AlertWindow.prefer("Person seen","Armed Stay",3,"Person seen","Armed Stay",2));
        assertFalse(AlertWindow.prefer("Person seen","Armed Stay",1,"Person seen","Armed Stay",2));
    }
    @Test public void validatesDurationAndDefaultsToThreeMinutes(){
        assertEquals(180,AlertWindow.DEFAULT_SECONDS);
        assertEquals(180,AlertWindow.durationSeconds(0));
        assertEquals(15,AlertWindow.durationSeconds(15));
        assertEquals(300,AlertWindow.durationSeconds(300));
    }
}

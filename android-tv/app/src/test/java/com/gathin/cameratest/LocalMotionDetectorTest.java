package com.gathin.cameratest;
import org.junit.Test;
import static org.junit.Assert.*;
import java.util.Arrays;
public class LocalMotionDetectorTest {
    @Test public void detectsSingleLocalizedChangeAndIgnoresGlobalBrightness(){
        LocalMotionDetector d=new LocalMotionDetector();
        byte[] base=new byte[100];Arrays.fill(base,(byte)60);
        byte[] bright=new byte[100];Arrays.fill(bright,(byte)100);
        assertFalse(d.update(base,8));assertFalse(d.update(bright,8));assertEquals(0,d.score());
        byte[] changed=bright.clone();Arrays.fill(changed,0,25,(byte)200);
        assertTrue(d.update(changed,8));assertEquals(25,d.score());
        assertFalse(d.update(changed,8));assertTrue(d.update(bright,8));
        d.reset();assertFalse(d.update(changed,8));
    }
    @Test public void sensitivityControlsSmallChanges(){
        LocalMotionDetector d=new LocalMotionDetector();
        byte[] first=new byte[100];byte[] second=first.clone();Arrays.fill(second,0,5,(byte)100);
        d.update(first,4);assertTrue(d.update(second,4));assertFalse(d.update(first,15));
    }
}

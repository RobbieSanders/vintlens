package com.gathin.cameratest;
import org.junit.Test;
import static org.junit.Assert.*;
import java.util.Arrays;
public class LocalMotionDetectorTest {
    @Test public void requiresTwoChangesAndIgnoresGlobalBrightness(){
        LocalMotionDetector d=new LocalMotionDetector();
        byte[] base=new byte[100];Arrays.fill(base,(byte)60);
        byte[] bright=new byte[100];Arrays.fill(bright,(byte)100);
        assertFalse(d.update(base,14));assertFalse(d.update(bright,14));
        byte[] changed=bright.clone();Arrays.fill(changed,0,25,(byte)200);
        assertFalse(d.update(changed,14));assertTrue(d.update(bright,14));
        d.reset();assertFalse(d.update(changed,14));
    }
}

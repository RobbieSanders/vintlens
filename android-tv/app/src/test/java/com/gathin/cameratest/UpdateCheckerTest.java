package com.gathin.cameratest;

import org.junit.Test;
import static org.junit.Assert.*;

public class UpdateCheckerTest {
    @Test public void comparesMultiDigitVersionsNumerically(){
        assertTrue(UpdateChecker.compareVersions("0.56.10","0.56.5")>0);
        assertTrue(UpdateChecker.compareVersions("1.0.0","0.99.9")>0);
        assertEquals(0,UpdateChecker.compareVersions("0.56.5","0.56.5"));
        assertTrue(UpdateChecker.compareVersions("0.56.4","0.56.5")<0);
    }

    @Test public void findsNewestAndroidTagAndIgnoresDesktopTags(){
        String json="[{\"tag_name\":\"v0.57.4\"},{\"tag_name\":\"desktop-v0.57.4\"},{\"tag_name\":\"android-v0.56.4\"},{\"tag_name\":\"android-v0.56.10\"},{\"tag_name\":\"android-v0.56.6\"}]";
        assertEquals("0.56.10",UpdateChecker.findNewerAndroidVersion(json,"0.56.5"));
        assertNull(UpdateChecker.findNewerAndroidVersion(json,"0.56.10"));
        assertNull(UpdateChecker.findNewerAndroidVersion("[{\"tag_name\":\"v0.99.0\"}]","0.56.5"));
        assertNull(UpdateChecker.findNewerAndroidVersion("","0.56.5"));
    }
}

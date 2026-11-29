package com.gathin.cameratest;

import org.junit.Test;
import static org.junit.Assert.*;

public class RealtimeSubscriberTest {
    @Test public void validatesPublishedTimesAndFlags(){
        assertEquals(1795900000000L,RealtimeSubscriber.publishMillis("17959000000000000"));
        assertEquals(-1,RealtimeSubscriber.publishMillis("invalid"));
        assertTrue(RealtimeSubscriber.fresh(100000,145000));
        assertFalse(RealtimeSubscriber.fresh(100000,145001));
        assertFalse(RealtimeSubscriber.fresh(160000,145000));
        assertTrue(RealtimeSubscriber.activeFlag(true));
        assertTrue(RealtimeSubscriber.activeFlag(1));
        assertFalse(RealtimeSubscriber.activeFlag(false));
        assertFalse(RealtimeSubscriber.activeFlag("0"));
        assertFalse(RealtimeSubscriber.activeFlag("arbitrary"));
        assertTrue(RealtimeSubscriber.numericId("12"));
        assertFalse(RealtimeSubscriber.numericId("../12"));
    }
    @Test public void correlatesOnlyNearbyCrossSourceTimes(){
        assertTrue(RealtimeSubscriber.crossSourceDuplicate(100000,145000));
        assertFalse(RealtimeSubscriber.crossSourceDuplicate(100000,145001));
        assertFalse(RealtimeSubscriber.crossSourceDuplicate(0,10000));
    }
}

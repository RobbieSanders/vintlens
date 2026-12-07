package com.gathin.cameratest;

import org.junit.Test;
import static org.junit.Assert.*;

public class LocalClipHandoffTest {
    @Test public void holdsWorkerUntilPopupRegistersRequest(){
        LocalClipHandoff handoff=new LocalClipHandoff();
        assertTrue(handoff.beginDelivery("first"));
        assertTrue(handoff.deliveryPending());
        assertFalse(handoff.beginDelivery("second"));
        handoff.cancelRequest();
        assertTrue(handoff.deliveryPending());
        assertTrue(handoff.request("first"));
        handoff.finishDelivery("other");
        assertTrue(handoff.deliveryPending());
        handoff.finishDelivery("first");
        assertFalse(handoff.deliveryPending());
        assertTrue(handoff.canPoll("first"));
        assertTrue(handoff.markResult("first"));
        assertFalse(handoff.canPoll("first"));
        assertFalse(handoff.markResult("first"));
        assertTrue(handoff.complete("first"));
        assertFalse(handoff.requested("first"));
    }
    @Test public void staleResultCannotCompleteNewRequest(){
        LocalClipHandoff handoff=new LocalClipHandoff();
        assertTrue(handoff.beginDelivery("first"));
        assertTrue(handoff.request("first"));
        handoff.finishDelivery("first");
        assertTrue(handoff.markResult("first"));
        handoff.cancelRequest();
        assertTrue(handoff.beginDelivery("second"));
        assertFalse(handoff.request("first"));
        assertTrue(handoff.request("second"));
        handoff.finishDelivery("second");
        assertFalse(handoff.complete("first"));
        assertTrue(handoff.canPoll("second"));
        assertTrue(handoff.complete("second"));
    }
    @Test public void rejectedOrTimedOutPopupDoesNotKeepRequest(){
        LocalClipHandoff handoff=new LocalClipHandoff();
        assertTrue(handoff.beginDelivery("first"));
        handoff.finishDelivery("first");
        assertFalse(handoff.request("first"));
        assertFalse(handoff.requested("first"));
        assertTrue(handoff.beginDelivery("second"));
        assertTrue(handoff.request("second"));
        handoff.finishDelivery("second");
        assertTrue(handoff.complete("second"));
        assertFalse(handoff.markResult("second"));
    }
}

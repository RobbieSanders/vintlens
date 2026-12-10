package com.gathin.cameratest;
import org.junit.Test;
import static org.junit.Assert.*;
public class SecurityPolicyTest {
    @Test public void renewNoticeOnlyDuringLastThreeDays(){
        long now=1000000000L, day=86400000L;
        assertEquals(0,SecurityPolicy.renewDaysLeft(now+30*day,now));
        assertEquals(0,SecurityPolicy.renewDaysLeft(now+3*day+1,now));
        assertEquals(3,SecurityPolicy.renewDaysLeft(now+3*day,now));
        assertEquals(1,SecurityPolicy.renewDaysLeft(now+60000,now));
        assertEquals(0,SecurityPolicy.renewDaysLeft(now-1,now));
        assertEquals(0,SecurityPolicy.renewDaysLeft(0,now));
    }
    @Test public void rememberedAccessExpiresAndNeverExceedsSession(){
        long now=1000000000L, end=now+SecurityPolicy.SESSION_MS;
        assertEquals(now+168*3600000L,SecurityPolicy.rememberedUntil(now,end,now,"balanced",168,false));
        assertEquals(0,SecurityPolicy.rememberedUntil(now-168*3600000L,end,now,"balanced",168,false));
        assertEquals(0,SecurityPolicy.rememberedUntil(now,end,now,"balanced",168,true));
        assertEquals(0,SecurityPolicy.rememberedUntil(now,end,now,"strict",168,false));
        assertEquals(end,SecurityPolicy.rememberedUntil(now,end,now,"convenience",168,false));
        assertEquals(now+1,SecurityPolicy.rememberedUntil(now,now+1,now,"balanced",168,false));
        assertEquals(0,SecurityPolicy.rememberedUntil(now+1,end,now,"balanced",168,false));
    }
    @Test public void exactlyThirtyDaysExpires(){
        long issued=1000000L;
        assertTrue(SecurityPolicy.valid(issued,issued,issued+SecurityPolicy.SESSION_MS-1));
        assertFalse(SecurityPolicy.valid(issued,issued,issued+SecurityPolicy.SESSION_MS));
    }
    @Test public void rollbackFailsClosed(){
        assertFalse(SecurityPolicy.valid(1000000L,2000000L,1500000L));
    }
    @Test public void recognizesPersonSeenAndKeepsPersonPreferenceIndependent(){
        assertEquals("Person seen",SecurityPolicy.kind("person_seen",""));
        assertEquals("Person seen",SecurityPolicy.kind("","Person seen"));
        assertEquals("Person seen",SecurityPolicy.kind("person_detected",""));
        assertEquals("Doorbell pressed",SecurityPolicy.kind("","Doorbell button pressed"));
        assertNull(SecurityPolicy.kind("unrecognized",""));
        assertTrue(SecurityPolicy.permitted("Person seen","Disarmed",true,true,true,true,true,false,true));
        assertFalse(SecurityPolicy.permitted("Person seen","Disarmed",true,true,true,true,true,true,false));
        assertFalse(SecurityPolicy.permitted("Person seen","Unknown",true,true,true,true,true,true,true));
        assertFalse(SecurityPolicy.permitted("Motion detected","Disarmed",true,true,true,true,true,false,true));
    }
    @Test public void recognizesDoorbellWordingFromOfficialApp(){
        assertEquals("Doorbell pressed",SecurityPolicy.kind("","Someone rang your Doorbell"));
        assertEquals("Doorbell pressed",SecurityPolicy.kind("","Someone rang the doorbell"));
        assertEquals("Doorbell pressed",SecurityPolicy.kind("doorbell_rung",""));
        assertNull(SecurityPolicy.kind("","Doorbell battery low"));
        assertEquals("Doorbell-related",SecurityPolicy.unknownEventCategory("","Doorbell battery low"));
        assertEquals("Other",SecurityPolicy.unknownEventCategory("","Private arbitrary name"));
    }
    @Test public void explicitEventAndAlarmFilters(){
        assertEquals("Person lingering",SecurityPolicy.kind("person_lingering",""));
        assertNull(SecurityPolicy.kind("armed_stay","Smart Deter enabled"));
        assertTrue(SecurityPolicy.permitted("Person lingering","Armed Stay",true,true,false,true,true,false));
        assertFalse(SecurityPolicy.permitted("Motion detected","Armed Stay",true,true,false,true,true,false));
        assertFalse(SecurityPolicy.permitted("Person lingering","Unknown",true,true,true,true,true,true));
        assertFalse(SecurityPolicy.permitted("Doorbell pressed","Disarmed",true,true,false,true,true,true));
    }
}

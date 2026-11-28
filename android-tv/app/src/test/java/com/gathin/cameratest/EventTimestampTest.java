package com.gathin.cameratest;

import org.junit.Test;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import static org.junit.Assert.*;

public class EventTimestampTest {
    private final long expected=Instant.parse("2026-11-28T20:25:22Z").toEpochMilli();
    @Test public void parsesOffsetAndNaiveWithFraction(){
        assertEquals(expected,EventTimestamp.parse("2026-11-28T20:25:22.000000",ZoneOffset.UTC));
        assertEquals(expected,EventTimestamp.parse("2026-11-28T20:25:22Z",ZoneOffset.UTC));
        assertEquals(expected,EventTimestamp.parse("2026-11-28T15:25:22-05:00",ZoneOffset.UTC));
        assertEquals(expected,EventTimestamp.parse("2026-11-28 15:25:22-0500",ZoneOffset.UTC));
        assertEquals(expected,EventTimestamp.parse("2026-11-28T15:25:22",ZoneId.of("America/New_York")));
        assertEquals("ISO without offset",EventTimestamp.format("2026-11-28T20:25:22.000000"));
        assertEquals("ISO with offset",EventTimestamp.format("2026-11-28T15:25:22-05:00"));
    }
    @Test public void parsesEpochAndRejectsBadValues(){
        assertEquals(expected,EventTimestamp.parse(Long.toString(expected/1000),ZoneOffset.UTC));
        assertEquals(expected,EventTimestamp.parse(Long.toString(expected),ZoneOffset.UTC));
        assertEquals(expected,EventTimestamp.parse(Long.toString(expected*1000),ZoneOffset.UTC));
        assertEquals(-1,EventTimestamp.parse("",ZoneOffset.UTC));
        assertEquals(-1,EventTimestamp.parse("not a time",ZoneOffset.UTC));
        assertEquals(-1,EventTimestamp.parse("2026-11-01T01:30:00",ZoneId.of("America/New_York")));
    }
}

package com.gathin.cameratest;

import java.util.*;
import org.junit.Test;
import static org.junit.Assert.*;

public class DetectionZonesTest {
    @Test public void legacyPresetsWork() {
        assertTrue(DetectionZones.allows(.4f, .05f, .5f, .15f, "Full frame"));
        assertFalse(DetectionZones.allows(.4f, .05f, .5f, .15f, "Ignore top 20%"));
        assertTrue(DetectionZones.allows(.4f, .25f, .5f, .45f, "Ignore top 20%"));
        assertFalse(DetectionZones.allows(.4f, .20f, .5f, .40f, "Ignore top 35%"));
        assertEquals("Ignore top 20%", DetectionZones.summary("Ignore top 20%"));
    }

    @Test public void includeAndExcludeRoundTripFromGrid() {
        boolean[][] grid = new boolean[DetectionZones.ROWS][DetectionZones.COLS];
        grid[2][2] = true;
        grid[2][3] = true;
        grid[3][2] = true;
        List<DetectionZones.Rect> rects = DetectionZones.fromGrid(grid);
        assertEquals(2, rects.size());

        String inc = DetectionZones.serialize("include", rects);
        assertTrue(inc.startsWith("include:"));
        assertEquals("Active zone (3 cells)", DetectionZones.summary(inc));
        // Center of cell (row 2, col 2) -> cx=0.3125, cy=0.50
        assertTrue(DetectionZones.allows(.26f, .42f, .36f, .58f, inc));
        // Outside cell (row 0, col 0)
        assertFalse(DetectionZones.allows(.02f, .02f, .10f, .12f, inc));

        String exc = DetectionZones.serialize("exclude", rects);
        assertTrue(exc.startsWith("exclude:"));
        assertEquals("Masked zone (3 cells)", DetectionZones.summary(exc));
        assertEquals("Watching 3 squares", DetectionZones.friendly(inc));
        assertEquals("Ignoring 3 squares", DetectionZones.friendly(exc));
        assertEquals("Whole picture", DetectionZones.friendly("Full frame"));
        assertEquals("Ignoring the top 20%", DetectionZones.friendly("Ignore top 20%"));
        assertFalse(DetectionZones.allows(.26f, .42f, .36f, .58f, exc));
        assertTrue(DetectionZones.allows(.02f, .02f, .10f, .12f, exc));

        boolean[][] restored = DetectionZones.toGrid(DetectionZones.parse(exc));
        assertEquals(3, DetectionZones.countCells(restored));
        assertTrue(restored[2][2] && restored[2][3] && restored[3][2]);
        assertFalse(restored[0][0]);
    }

    @Test public void emptyOrInvalidFallsBackToFullFrame() {
        assertEquals("Full frame", DetectionZones.serialize("include", Collections.emptyList()));
        assertEquals("full", DetectionZones.parse("garbage").mode);
        assertTrue(DetectionZones.allows(.5f, .5f, .6f, .6f, "garbage"));
    }

    @Test public void addMaskedBoxPadsDeduplicatesAndProtectsIncludeZones() {
        DetectionZones.MaskResult first = DetectionZones.addMaskedBox("Full frame", .80f, .35f, .96f, .70f);
        assertTrue(first.added);
        assertFalse(DetectionZones.allows(.80f, .35f, .96f, .70f, first.serialized));
        assertTrue(DetectionZones.allows(.20f, .35f, .36f, .70f, first.serialized));

        DetectionZones.MaskResult dup = DetectionZones.addMaskedBox(first.serialized, .80f, .35f, .96f, .70f);
        assertFalse(dup.added);

        String includeRaw = DetectionZones.serialize("include", Collections.singletonList(new DetectionZones.Rect(.1f, .1f, .9f, .9f)));
        DetectionZones.MaskResult kept = DetectionZones.addMaskedBox(includeRaw, .80f, .35f, .96f, .70f);
        assertFalse(kept.added);
        assertEquals(includeRaw, kept.serialized);
    }
}

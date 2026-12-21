package com.gathin.cameratest;

import java.util.*;

/** Pure-Java detection zone parsing, serialization, 8x5 D-pad grid conversion and box filtering. */
final class DetectionZones {
    static final int COLS = 8;
    static final int ROWS = 5;

    static final class Rect {
        final float left, top, right, bottom;
        Rect(float left, float top, float right, float bottom) {
            this.left = left;
            this.top = top;
            this.right = right;
            this.bottom = bottom;
        }
    }

    static final class Zone {
        final String mode;
        final List<Rect> rects;
        Zone(String mode, List<Rect> rects) {
            this.mode = mode;
            this.rects = rects;
        }
    }

    private static float clip(float x) {
        return Math.max(0f, Math.min(1f, x));
    }

    private static Rect normalize(float l, float t, float r, float b) {
        if (!Float.isFinite(l) || !Float.isFinite(t) || !Float.isFinite(r) || !Float.isFinite(b)) return null;
        float x1 = clip(Math.min(l, r)), x2 = clip(Math.max(l, r));
        float y1 = clip(Math.min(t, b)), y2 = clip(Math.max(t, b));
        if (x2 - x1 < 0.03f || y2 - y1 < 0.03f) return null;
        return new Rect(x1, y1, x2, y2);
    }

    static Zone parse(String raw) {
        if (raw == null || raw.isEmpty() || "Full frame".equals(raw)) {
            return new Zone("full", Collections.emptyList());
        }
        if ("Ignore top 20%".equals(raw)) {
            return new Zone("exclude", Collections.singletonList(new Rect(0f, 0f, 1f, 0.20f)));
        }
        if ("Ignore top 35%".equals(raw)) {
            return new Zone("exclude", Collections.singletonList(new Rect(0f, 0f, 1f, 0.35f)));
        }
        String mode = null;
        String body = null;
        if (raw.startsWith("include:")) {
            mode = "include";
            body = raw.substring("include:".length());
        } else if (raw.startsWith("exclude:")) {
            mode = "exclude";
            body = raw.substring("exclude:".length());
        }
        if (mode == null || body == null || body.isEmpty()) {
            return new Zone("full", Collections.emptyList());
        }
        ArrayList<Rect> rects = new ArrayList<>();
        String[] parts = body.split(";");
        for (String part : parts) {
            if (rects.size() >= 40) break;
            String[] nums = part.split(",");
            if (nums.length != 4) continue;
            try {
                Rect rect = normalize(
                    Float.parseFloat(nums[0].trim()),
                    Float.parseFloat(nums[1].trim()),
                    Float.parseFloat(nums[2].trim()),
                    Float.parseFloat(nums[3].trim())
                );
                if (rect != null) rects.add(rect);
            } catch (NumberFormatException ignored) {}
        }
        return rects.isEmpty() ? new Zone("full", Collections.emptyList()) : new Zone(mode, rects);
    }

    static String serialize(String mode, List<Rect> rects) {
        if ((!"include".equals(mode) && !"exclude".equals(mode)) || rects == null || rects.isEmpty()) {
            return "Full frame";
        }
        StringBuilder sb = new StringBuilder(mode).append(':');
        int count = 0;
        for (Rect r : rects) {
            if (r == null || count >= 40) continue;
            Rect norm = normalize(r.left, r.top, r.right, r.bottom);
            if (norm == null) continue;
            if (count > 0) sb.append(';');
            sb.append(String.format(Locale.US, "%.3f,%.3f,%.3f,%.3f", norm.left, norm.top, norm.right, norm.bottom));
            count++;
        }
        return count == 0 ? "Full frame" : sb.toString();
    }

    static boolean[][] toGrid(Zone zone) {
        boolean[][] grid = new boolean[ROWS][COLS];
        if (zone == null || "full".equals(zone.mode) || zone.rects.isEmpty()) return grid;
        for (int r = 0; r < ROWS; r++) {
            float cy = (r + 0.5f) / ROWS;
            for (int c = 0; c < COLS; c++) {
                float cx = (c + 0.5f) / COLS;
                for (Rect rect : zone.rects) {
                    if (cx >= rect.left && cx <= rect.right && cy >= rect.top && cy <= rect.bottom) {
                        grid[r][c] = true;
                        break;
                    }
                }
            }
        }
        return grid;
    }

    static List<Rect> fromGrid(boolean[][] grid) {
        ArrayList<Rect> rects = new ArrayList<>();
        if (grid == null) return rects;
        for (int r = 0; r < Math.min(ROWS, grid.length); r++) {
            if (grid[r] == null) continue;
            int c = 0;
            int cols = Math.min(COLS, grid[r].length);
            while (c < cols) {
                if (!grid[r][c]) { c++; continue; }
                int start = c;
                while (c < cols && grid[r][c]) c++;
                rects.add(new Rect(start / (float) COLS, r / (float) ROWS, c / (float) COLS, (r + 1) / (float) ROWS));
            }
        }
        return rects;
    }

    static int countCells(boolean[][] grid) {
        if (grid == null) return 0;
        int total = 0;
        for (boolean[] row : grid) {
            if (row == null) continue;
            for (boolean cell : row) if (cell) total++;
        }
        return total;
    }

    static String summary(String raw) {
        if (raw == null || raw.isEmpty() || "Full frame".equals(raw)) return "Full frame";
        if ("Ignore top 20%".equals(raw) || "Ignore top 35%".equals(raw)) return raw;
        Zone z = parse(raw);
        if ("full".equals(z.mode) || z.rects.isEmpty()) return "Full frame";
        int cells = countCells(toGrid(z));
        String prefix = "include".equals(z.mode) ? "Active zone" : "Masked zone";
        if (cells > 0) return prefix + " (" + cells + (cells == 1 ? " cell)" : " cells)");
        return prefix + " (" + z.rects.size() + (z.rects.size() == 1 ? " area)" : " areas)");
    }

    /** Plain-language zone summary for settings screens. */
    static String friendly(String raw) {
        if ("Ignore top 20%".equals(raw)) return "Ignoring the top 20%";
        if ("Ignore top 35%".equals(raw)) return "Ignoring the top 35%";
        if (raw == null || raw.isEmpty() || "Full frame".equals(raw)) return "Whole picture";
        Zone z = parse(raw);
        if ("full".equals(z.mode) || z.rects.isEmpty()) return "Whole picture";
        int cells = countCells(toGrid(z));
        int n = cells > 0 ? cells : z.rects.size();
        String unit = cells > 0 ? (n == 1 ? " square" : " squares") : (n == 1 ? " area" : " areas");
        return ("include".equals(z.mode) ? "Watching " : "Ignoring ") + n + unit;
    }

    static boolean allows(float left, float top, float right, float bottom, String raw) {
        Zone z = parse(raw);
        if ("full".equals(z.mode) || z.rects.isEmpty()) return true;
        float cx = (clip(left) + clip(right)) / 2f;
        float cy = (clip(top) + clip(bottom)) / 2f;
        boolean hit = false;
        for (Rect r : z.rects) {
            if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) {
                hit = true;
                break;
            }
        }
        return "include".equals(z.mode) ? hit : !hit;
    }

    static final class MaskResult {
        final String serialized;
        final boolean added;
        final String reason;
        MaskResult(String serialized, boolean added, String reason) {
            this.serialized = serialized;
            this.added = added;
            this.reason = reason;
        }
    }

    /** Adds a padded masked (exclude) rectangle around a normalized [0..1] false-positive box. */
    static MaskResult addMaskedBox(String raw, float left, float top, float right, float bottom) {
        return addMaskedBox(raw, left, top, right, bottom, 0.025f);
    }

    static MaskResult addMaskedBox(String raw, float left, float top, float right, float bottom, float pad) {
        Rect rect = normalize(
            clip(Math.min(left, right) - pad),
            clip(Math.min(top, bottom) - pad),
            clip(Math.max(left, right) + pad),
            clip(Math.max(top, bottom) + pad)
        );
        Zone current = parse(raw);
        String currentSerialized = serialize(current.mode, current.rects);
        if (rect == null) return new MaskResult(currentSerialized, false, "This spot is too small to ignore.");
        if ("include".equals(current.mode)) {
            return new MaskResult(currentSerialized, false, "This camera only watches areas you picked. Change its detection area under Settings › Smart detection.");
        }
        float cx = (rect.left + rect.right) / 2f;
        float cy = (rect.top + rect.bottom) / 2f;
        float rectArea = (rect.right - rect.left) * (rect.bottom - rect.top);
        for (Rect r : current.rects) {
            if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) continue;
            float ix = Math.max(0f, Math.min(r.right, rect.right) - Math.max(r.left, rect.left));
            float iy = Math.max(0f, Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top));
            if (rectArea > 0f && (ix * iy) / rectArea >= 0.7f) {
                return new MaskResult(currentSerialized, false, "This spot is already being ignored.");
            }
        }
        if (current.rects.size() >= 40) {
            return new MaskResult(currentSerialized, false, "This camera already ignores as many spots as allowed.");
        }
        ArrayList<Rect> next = new ArrayList<>(current.rects);
        next.add(rect);
        return new MaskResult(serialize("exclude", next), true, null);
    }
}

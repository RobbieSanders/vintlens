# Camera start-up speed: findings and plan

Status as of 0.56.4. This is based on the owner's safe reports (Dec 10, 2026) and a review of the code that opens cameras.

## What the reports show

| Measurement (0.56.2–0.56.4) | Value |
| --- | --- |
| Relay sign-in and setup (`OPTIONS` → `PLAY 200 OK`) | All in the same second; never the bottleneck |
| Single camera, cold, HD | about 770 ms to first frame |
| Dashboard tiles, cold | 1003–1012 ms (three cameras) |
| Doorbell (Camera 2), cold | about 7.6 s |
| Returning to the dashboard from a camera | Tiles start again from "Connecting" |

The network, the relay and FFmpeg are not slow. The time goes to four things, in order of how much they hurt:

### 1. Round trips are almost always cold (biggest problem)

- The dashboard plays **SD**. The camera page plays the camera's remembered quality, which is **HD** for this owner. Opening a camera from the dashboard therefore cannot reuse the dashboard's warm SD connection, so it starts a new HD connection from scratch.
- In 0.56.3 and later, opening HD closes that camera's idle SD connection, to stay under the panel's connection limit. Going back to the dashboard then has to reconnect that tile from scratch.
- Neighbor prewarming (0.56.4) also uses HD, which pushes the dashboard's SD connections out again.

**Result:** dashboard → camera → dashboard is a full cold start in both directions. That is the "it's always loading" feeling.

### 2. The renderer reacts late (up to about 0.5 s lost per open, easy to fix)

- `LiveVideo.tsx` polls for the first frame every 500 ms on the dashboard and every 250 ms on a camera page. The "Connecting…" overlay stays up until the next poll, even when video is already playing. This is also why every dashboard time in the reports is about 1,000 ms: two polls.
- `mse.ts` jumps to the live edge only from a 500 ms timer. A warm join receives a keyframe group whose timestamps start well after 0. The video element sits at `currentTime = 0`, outside the buffered range, until that timer fires. A warm join that the main process serves in about 40 ms can therefore *show* up to about 0.5 s later.
- Dashboard tiles start 0, 100, 200 and 300 ms apart on purpose. This could be lower now that connections are shared.

### 3. Cold start waits for the camera's next keyframe (camera-bound)

- FFmpeg can only output video from a keyframe. With `-analyzeduration`/`-probesize 500000` it also waits for stream analysis.
- For most cameras this costs about 0.7–1 s. The doorbell takes about 7 s, almost certainly because of its own wake-up and keyframe interval. The app cannot shorten this; it can only hide it by keeping the camera connected.

### 4. Connection limits

- The Vivint panel or cameras allow only a few RTSP sessions. 0.56.3 added a 4-per-host budget and evicts idle connections. That fixed the 15 s waits, but it is why warm connections can't simply be kept forever.
- The real limit is unknown and might be 4, 6 or per camera. It has not been measured.

## Plan, in order

| # | Change | Expected gain | Effort |
| --- | --- | --- | --- |
| 1 | **Seamless HD upgrade.** The camera page starts on the warm SD stream immediately, opens HD in a hidden second `<video>` and swaps when HD has its first frame. Opening HD does *not* close the SD connection; it lingers so the dashboard comes back warm. | Opening a camera feels instant (about 50 ms), and returning to the dashboard is instant | Medium |
| 2 | **Event-driven first frame.** Use `requestVideoFrameCallback` (Chromium supports it) to clear the overlay and record timing on the actual first painted frame. In `mse.ts`, jump to the live edge in the first `updateend` instead of waiting for the 500 ms timer. | 0.25–0.5 s off every open, plus accurate timings in safe reports | Small |
| 3 | **Measure the panel's real connection limit.** Add a diagnostics tool that opens SD streams one by one until the panel refuses or stalls, then store the limit per host. Replace the fixed `MAX_PER_HOST = 4`. | Lets more cameras stay warm (all SD + current HD) without the 15 s waits coming back | Small–medium |
| 4 | **Keep the dashboard warm while on a camera page.** With a known limit (#3), keep every dashboard SD stream alive while a camera page is open, instead of only the neighbors. Prewarm neighbors in the quality the dashboard uses, then upgrade (#1). | Every Prev/Next and back-to-dashboard is instant | Small once #1 and #3 are done |
| 5 | **Per-open timeline in the safe report:** IPC open → FFmpeg spawn → relay `PLAY` → init segment → first keyframe fragment → first painted frame. | Shows exactly where the remaining time goes for each camera | Small |
| 6 | **Lower the dashboard stagger** from 100 ms to about 25 ms per tile. Try `-analyzeduration 0` with `-probesize 32` for video-only SD (the stream description already carries SPS/PPS). Fall back to the current values on failure. | About 0.1–0.3 s per cold tile | Small, needs testing on real cameras |
| 7 | **Doorbell:** keep "Keep connected" for SD *and* the page quality, or show the last cached frame (a still from the warm connection) instantly while live video starts. | The doorbell never shows a blank tile | Small |

What won't help: the trimmed FFmpeg build (smaller download only), a different player (the decoder is not the bottleneck), or more CPU or GPU.

## Done in 0.56.5

- **#1 Seamless HD upgrade:** when HD is chosen and the camera's SD stream is already connected, the page shows SD immediately and swaps to HD on HD's first frame (`LiveVideo.tsx`). Opening HD no longer closes the SD connection. Prewarming (neighbors, hover, keep-connected) uses SD.
- **No silent quality changes:** HD stays HD across retries (the old automatic HD→SD fallback is removed). If HD can't connect, the page says so. HD's first-frame timeout is 10 s instead of 7 s.
- **#2 Event-driven first frame:** `requestVideoFrameCallback` clears "Connecting…" on the first presented frame. `mse.ts` jumps to the live edge as soon as data is appended.
- **#3 (adaptive):** the per-system session budget starts at 5. It drops automatically when a camera answers RTSP 453/503 through the relay. A new connection with no video after 4 s releases idle warm connections on the same system.
- **#5:** safe reports show, for each camera, whether it used a warm connection or a new one (with stream-ready and first-video times), plus a "LIVE CONNECTIONS" section.
- **#6 (partial):** dashboard stagger reduced to 25 ms per tile.

## Corrected in 0.56.6 (from the owner's 0.56.5 report)

- **The SD stand-in broke HD.** These cameras refuse or stall HD while the same camera's SD stream is open (FFmpeg: "Error opening output files: Invalid argument"). The stand-in is removed, and other qualities of a camera close before a new one opens again (as in 0.56.3/0.56.4). Instead, the **last picture** of each camera (memory only, cleared on lock) is shown instantly until live video starts. Prewarming never opens a second quality of a connected camera.
- **The relay was being switched off by mistake.** Connections closed on purpose before their first frame were counted as relay failures. Because every camera shares the panel's address, one such close moved all cameras to slower direct connections. Only real failures count now. A stopped relay restarts by itself, and shutdown cleanup runs in `will-quit` instead of the cancellable `before-quit`.
- **The 4-second "slow start" release is removed.** Cold starts of 3–6 s are normal for these cameras, so it kept closing useful warm connections.
- **Dashboard stagger is back to 100 ms.**
- FFmpeg errors in reports now include the last three lines.

Still open: #4 (keep every dashboard stream warm on camera pages once the limit is known), #6 probe tuning, #7 last-frame stills.

## How to verify each change

- `npm run smoke:media` must keep passing. Warm join should stay at about 40 ms in the renderer report.
- Ask the owner for a safe report after: (a) a cold dashboard open, (b) dashboard → camera, (c) Prev/Next three times, (d) back to the dashboard. With #5, each step shows its own timeline.
- Targets: (b) and (c) under 150 ms to first painted frame, (d) under 150 ms for every tile except a camera that wasn't connected, and cold tiles at the camera's keyframe time plus at most 300 ms.

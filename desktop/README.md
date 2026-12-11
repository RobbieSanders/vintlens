# VintLens for Windows (desktop)

Desktop version of the VintLens Android TV app, built with **Electron + TypeScript + React**. Same features, same security model and same Vivint endpoints, plus desktop extras. Independent and unofficial; not affiliated with Vivint.

## Run it

Requires Node.js 22 or newer (tested with Node 26) on Windows 10/11 x64.

```powershell
cd desktop
npm install          # also downloads FFmpeg, Electron and the offline AI model
npm run dev          # start with hot reload
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Development app with hot reload |
| `npm test` | Unit tests (ported Android JUnit suite plus desktop tests) |
| `npm run typecheck` | TypeScript checks for main and renderer |
| `npm run smoke:media` | End-to-end video test against a password-protected synthetic RTSP camera (MediaMTX, downloaded on first run): auth relay, live view, warm camera switching, DVR, clip export and detection frames |
| `node scripts/ui-preview.mjs` | Screenshots of the real UI against a mock bridge (no Vivint account needed) |
| `npm run dist` | Windows installer in `dist/` (NSIS, per-user) |
| `npm run release` | Same, and publishes a GitHub release for auto-update (needs `VINTLENS_UPDATE_REPO` and `GH_TOKEN`) |

## Features

- **Sign-in:** Vivint OAuth/PKCE, MFA, a six-digit PIN with 5-attempt lockout, a 30-day session, Strict/Balanced/Convenience PIN modes, idle lock, lock on Windows lock or sleep, and protected settings with a 5-minute window.
- **30-day renewal:** a dashboard banner and a daily Windows notification during the last three days. "Renew Vivint sign-in" (Settings › Account) signs in again and restarts the 30 days, keeping your PIN and settings.
- **Cameras:**
  - Focus (1), Quad (4) or Large (9) dashboard with pages; All cameras; favorites, hide and reorder.
  - SD/HD remembered per camera, and audio.
  - Bounded reconnects with HD→SD fallback; keep-display-awake.
- **Fast camera switching:** each camera connection is shared, kept warm for 10 seconds, and replays its latest keyframe group to new viewers. Opening a camera from the dashboard takes about 40 ms instead of about 1.2 s plus the camera's keyframe interval. Hovering Prev/Next or a camera card prewarms that camera.
- **Desktop extras:**
  - Full screen with auto-hiding controls (double-click a tile, or press F).
  - Always-on-top pop-out camera windows that stay open while VintLens is minimized.
  - Save snapshot (PNG) and Save DVR clip (MP4) via right-click or More.
  - Mouse-wheel scrubbing on the DVR.
- **Local DVR:** a rolling buffer of 5–60 minutes with rewind timeline, pause, ±10 s steps and Go live. It falls back to direct live on failure.
- **Activity:** history with type, camera and date filters, thumbnails, and 60-second auto refresh. Recordings stream over a proxy that never follows redirects, falling back to download. Imported MP4 playback is supported.
- **Notifications:**
  - Quick setup: which cameras, which events, when, and how alerts appear. Everything else is under Advanced.
  - History polling with backoff and PubNub instant doorbell alerts; keeps the priority window and cross-source dedup.
  - Alerts appear as an always-on-top popup (live, recorded, snapshot or text preview) or as a Windows notification.
- **Local detection:** basic motion or AI person detection on one camera, using the Live or Buffered engine, with snapshot or recorded-clip previews and a pause schedule.
- **Diagnostics:**
  - Every TV report, plus **Copy safe report**: app version, Windows and hardware summary, settings and diagnostics, copied to the clipboard. Camera names are replaced with numbers; addresses, e-mails, URLs and IDs are masked.
- **Per-camera compatibility:** streams that start slowly or cannot be shown directly (for example intra-refresh H.264 or H.265 on PCs without support) are detected automatically and get a longer start-up or **TV-style playback** for that stream only: FFmpeg decodes the camera video itself, as VLC does on the TV, and the pictures are drawn straight into the window (no audio in this mode). Remembered for 30 days (Settings › Playback › Reset per-camera video fixes). Alert previews and the DVR convert such streams to standard H.264 instead, using a hardware encoder verified on the PC (NVIDIA, AMD or Intel via Windows) or software, capped at 1080p.
- **Updates:** automatic once releases are published to GitHub (see below).

## Navigation

Every secondary screen has a back button at the top left. Esc also goes back, or leaves full screen first. Settings has **Back to cameras** and **Done**. Screens opened from Settings (Organize, Refresh, Imported recordings, Change PIN) return to Settings.

## How the Android pieces map

| Android TV | Desktop |
| --- | --- |
| LibVLC (RTSP) | FFmpeg remuxes RTSP to fragmented MP4 for Media Source Extensions. Opus audio becomes AAC. HEVC or unsupported codecs switch on "Video compatibility mode" (H.264 via x264 or Windows Media Foundation) |
| Media3 HLS (DVR, local clips) | FFmpeg HLS (fMP4) + hls.js |
| Android Keystore session | Electron `safeStorage` (Windows DPAPI, per Windows user) |
| SharedPreferences | JSON files in `%APPDATA%\VintLens\preferences` (same key names as the TV app) |
| Foreground service | Main process + system tray icon (closing the window keeps monitoring when notifications are on) |
| Overlay window (`SYSTEM_ALERT_WINDOW`) | Frameless always-on-top popup window |
| `FLAG_SECURE` | `setContentProtection(true)`: windows are excluded from screenshots and screen sharing |
| TFLite EfficientDet-Lite0 in an isolated process | ONNX Runtime + SSD MobileNet v1 (COCO) in an Electron utility process, CPU, 1 thread |
| OkHttp / grpc-okhttp | Node `fetch` (manual redirects) / `@grpc/grpc-js` |
| Boot receiver | "Start in the background when Windows starts" (notifications on) |
| TV screen off / on | Windows lock or sleep / unlock or resume |

## Security notes

- RTSP credentials, tokens and signed media URLs stay in the main process. The UI only gets opaque `vlmedia://` handles that expire with the session or window.
- **Camera passwords never appear on a command line.** FFmpeg connects to a local relay (`rtsp://127.0.0.1:<port>/<single-use token>`). The relay forwards to the camera and answers its Basic/Digest authentication challenges. Tokens expire after 30 seconds and work only once.
- All Vivint requests are pinned to `id.vivint.com`, `www.vivintsky.com` and `grpc.vivintsky.com`. Media is only fetched from trusted Vivint/Wasabi HTTPS links, without redirects or credential forwarding.
- Renderer windows run sandboxed with context isolation and a strict CSP. Navigation, new windows and permission requests are denied.
- Locking, sleeping, expiry or sign-out closes every stream, warm connection, DVR buffer and pop-out window.

## Building releases

- **Smaller installer (trimmed FFmpeg):** the `ffmpeg` job in `.github/workflows/build-desktop.yml` cross-compiles an LGPL FFmpeg containing only what VintLens uses (RTSP, H.264/HEVC/Opus/AAC, MP4/HLS, D3D11/DXVA2 decoding, and the NVIDIA NVENC, AMD AMF and Windows Media Foundation H.264 encoders used for per-camera conversion). When `resources/ffmpeg/ffmpeg.exe` is present, the installer ships it instead of the GPL ffmpeg-static binary, which saves roughly 65 MB and removes the GPL obligations. If that job fails, the build falls back to ffmpeg-static automatically. *Not yet run in CI from this machine.*
- **Code signing:** add the repository secrets `WINDOWS_CERTIFICATE` (base64-encoded `.pfx`) and `WINDOWS_CERTIFICATE_PASSWORD`. Builds are then signed automatically and SmartScreen stops warning once the certificate has reputation. An OV certificate (about $200–400 a year) works; EV certificates get reputation immediately. Unsigned builds keep working.
- **Auto-update:** set the repository variable `VINTLENS_UPDATE_REPO` to `owner/repo` and run the workflow with *publish* checked. Installed apps then check GitHub Releases every 6 hours, download in the background and offer "Restart to update" (tray and Settings › Account).

The default local build still bundles the GPL ffmpeg-static binary. Review `resources/licenses/THIRD-PARTY.txt` before public distribution.

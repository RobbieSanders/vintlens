# VintLens

**Your home. Always in sight.**

An independent, free, open-source Vivint camera viewer for **Windows desktop** and **Android TV / Google TV**, built by [@1TickRob](https://x.com/1TickRob). No ads, no subscriptions, and no third-party cloud servers.

> **Disclaimer:** VintLens is an unofficial community project and is not affiliated with, endorsed by, or supported by Vivint. Use only with your own authorized Vivint account and cameras.

---

## Downloads

All official installers and APKs are published on the [**GitHub Releases**](https://github.com/RobbieSanders/vintlens/releases) page:

| Platform | File to Download | Auto-Update |
| --- | --- | --- |
| **Windows 10 / 11 (x64)** | [`VintLens-Setup-x.y.z.exe`](https://github.com/RobbieSanders/vintlens/releases/latest) | Built-in automatic download & one-click restart |
| **Android TV / Google TV (Android 8.0+)** | `VintLens-vx.y.z.apk` from the latest **`android-v*`** release on [Releases](https://github.com/RobbieSanders/vintlens/releases) | In-app update check & dashboard banner (install new APK over existing app) |

---

## Features

- **Live Multi-Camera Dashboard:** Automatic camera discovery, Focus (1) / Quad (4) / Large (9 on desktop) layouts, favorites, hide & reorder, SD/HD remembered per camera, and live audio.
- **Smart Compatibility:** Automatically handles tricky camera streams, hides broken/choppy HD per camera, and keeps cameras switching fast.
- **Local DVR (TimeShift):** Rolling 5–60 minute local rewind buffer with pause, ±10s seek, Go Live, and MP4 clip export (desktop).
- **Activity & Recordings:** Event history with type, camera, and date filters, thumbnails, recorded clip playback, and imported MP4 playback.
- **Notifications & Always-on-Top Popups:** Real-time doorbell/person alerts (PubNub + history polling), alarm-mode filters (Home / Away / Disarmed), quiet hours, and live/recorded/snapshot popup previews over other apps.
- **Offline Local Detection:** Opt-in on-device motion or AI person detection (ONNX Runtime on Windows, TensorFlow Lite in an isolated process on Android TV) — no video is ever uploaded.
- **Desktop Extras:** Always-on-top pop-out camera windows, full screen with auto-hiding controls, snapshots (PNG), DVR clip export (MP4), remembered window bounds, and multi-monitor popup placement.
- **Privacy & Security:** Local encrypted sessions (Windows DPAPI / Android Keystore), 6-digit PIN with lockout and idle/sleep lock, `FLAG_SECURE` / screen-capture protection, and a local RTSP relay on desktop so camera passwords never appear on command lines.

---

## How to Install on Windows Desktop

**Requirements:** Windows 10 or 11 (64-bit) on the same local network as your Vivint cameras.

1. Go to [**Latest Release**](https://github.com/RobbieSanders/vintlens/releases/latest) and download **`VintLens-Setup-x.y.z.exe`**.
2. Double-click the installer to run it.
   - *Note:* Because community builds are not code-signed yet, Windows SmartScreen may show *"Windows protected your PC."* Click **More info → Run anyway** to continue.
3. Launch **VintLens**, sign in to your Vivint account, complete two-factor verification, and set a 6-digit PIN.
4. **Updating:** VintLens checks GitHub Releases automatically on startup and every 6 hours (or manually in **Settings › Account › Updates**). When a new version downloads, click **Restart to update** from the dashboard banner or system tray icon.

---

## How to Install on Android TV / Google TV

**Requirements:** Android TV / Google TV running **Android 8.0 (API 26) or newer** (e.g. Sony Bravia, NVIDIA Shield, Chromecast with Google TV, Onn 4K, Fire TV) on the same local network as your Vivint cameras.

### Option 1 — Easiest (directly on your TV using Downloader, no PC required)

1. On your TV, open the **Google Play Store** and install **Downloader by AFTVnews**.
2. Allow Downloader to install apps:
   - Open your TV's **Settings › Apps › Security & restrictions › Unknown sources** (on newer Google TV: **Settings › Apps › Special app access › Install unknown apps**).
   - Turn **ON** permission for **Downloader**.
3. Open **Downloader** and enter:
   ```
   https://github.com/RobbieSanders/vintlens/releases
   ```
4. Scroll to the latest **`VintLens for Android TV`** (`android-v...`) release and click **`VintLens-vx.y.z.apk`** to download it.
5. When the download finishes, select **Install** → **Open**.

### Option 2 — USB Flash Drive or "Send Files to TV"

1. On your phone or computer, download the latest **`VintLens-vx.y.z.apk`** from [**Releases**](https://github.com/RobbieSanders/vintlens/releases) (look for the latest `android-v...` release).
2. Transfer the APK to your TV using a USB drive or an app like **Send Files to TV** from the Play Store.
3. Open the APK using a TV file manager (such as **File Manager+** or **FX**), allow **Install unknown apps** for that file manager if prompted, and select **Install**.

### Option 3 — ADB from a Computer (fastest for upgrades)

1. On your TV, enable **Developer options** (*Settings › System › About › click Android TV OS build 7 times*), then turn on **USB debugging** / **Network debugging** under *Developer options*.
2. Note your TV's IP address (*Settings › Network & Internet*) and run from your computer:
   ```sh
   adb connect <TV_IP_ADDRESS>
   adb install -r VintLens-v0.56.5.apk
   adb shell am start -n com.gathin.cameratest/.MainActivity
   ```

### First-Time Setup & Upgrading on TV

- **First launch:** Sign in to your Vivint account, complete verification, and create a 6-digit PIN. To show camera alert popups over YouTube, Netflix, or other apps, enable notifications in **Settings › Notifications** and grant **"Display over other apps"** when prompted.
- **Upgrading to a newer TV version:** Install the new APK directly **over** your existing installation (`adb install -r` or clicking **Install** on the TV). **Do not uninstall VintLens first** — upgrading in place keeps your Vivint session, PIN, camera order, and notification settings.
- **Update notifications on TV:** VintLens checks GitHub Releases for newer Android TV versions and shows a banner on the dashboard (and under **Settings › Account › Updates**). Android TV does not permit silent background self-installs for sideloaded apps, so install the new APK using any of the options above.

---

## Platform Status

| Platform | Status | Source |
| --- | --- | --- |
| **Windows Desktop (Electron)** | Active & tested with real Vivint accounts | [`desktop/`](desktop/README.md) |
| **Android TV / Google TV** | Active & tested on Sony Bravia Android TV | [`android-tv/`](android-tv/) |
| **Fire OS (Fire TV)** | Candidate (Android APK compatible; untested) | [`android-tv/`](android-tv/) |
| **Samsung Tizen / LG webOS / Roku / Vega OS** | Planned | [`docs/roadmap.md`](docs/roadmap.md) |

---

## Documentation & Building from Source

- [Windows desktop guide & dev commands](desktop/README.md)
- [Detailed installation notes](docs/install.md)
- [Compatibility & requirements](docs/compatibility.md)
- [Building from source](docs/building.md)
- [Platform roadmap](docs/roadmap.md)

---

## Legal & Safety

Provided free of charge, **AS IS** and **AS AVAILABLE**, without warranties of any kind. Use only with accounts and cameras you are authorized to access, and follow applicable laws and service terms. VintLens is **not** a substitute for official alarm monitoring, emergency response, or critical security decisions. Third-party license notices are included in [`android-tv/app/src/main/assets/licenses/THIRD-PARTY.txt`](android-tv/app/src/main/assets/licenses/THIRD-PARTY.txt) and in-app under **Settings › Account › License notices**.

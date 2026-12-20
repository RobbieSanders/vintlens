# VintLens

**Your home. Always in sight — on Windows PC and Android TV.**

An independent, free, open-source Vivint security camera viewer for **Windows 10 / 11 desktop** and **Android TV / Google TV**, built by [@1TickRob](https://x.com/1TickRob). No ads, no subscriptions, and no third-party cloud servers.

> **Disclaimer:** VintLens is an unofficial community project and is not affiliated with, endorsed by, or supported by Vivint. Use only with your own authorized Vivint account and cameras.

---

## Quick Downloads

| Platform | Direct Link | Updates |
| --- | --- | --- |
| **Windows 10 / 11 (64-bit PC)** | **[Download Latest Windows Installer (`.exe`)](https://github.com/RobbieSanders/vintlens/releases/latest)** | In-app yellow update banner — click to download & restart |
| **Android TV / Google TV (Android 8.0+)** | **[Download Latest Android TV APK (`.apk`)](https://github.com/RobbieSanders/vintlens/releases?q=android-v&expanded=true)** *(also linked at the top of the [Latest Release](https://github.com/RobbieSanders/vintlens/releases/latest) page)* | In-app update banner — install new APK over existing app |

> [!TIP]
> Clicking the **Releases** link on the right side of GitHub opens the latest Windows release, which also has a **direct 1-click Android TV APK download link** right at the top so you never have to search for it.

---

## Features

- **Live Multi-Camera Dashboard:** Automatic camera discovery, adaptive grid layouts (1 / 2 / 4 / 6 / 9 cameras), drag-and-drop reorder, hide/favorite, SD/HD remembered per camera, 1×–4× digital zoom & pan (Windows), and live audio.
- **Fast Offline Local AI (Per-Camera):** On-device **YOLOX-s** AI on Windows (watching up to 6 cameras at once) and **EfficientDet** AI on Android TV — with **per-camera** settings for People / Vehicles / Animals, sensitivity, night IR shadow enhancement, 24/7 vs. alarm-mode alerts, and interactive **detection zones** (draw active/masked boxes on Windows, 8×5 D-pad grid on Android TV). No video ever leaves your network.
- **Notifications & Always-on-Top Popups:** ~1 second Local AI alerts with **Snapshot + Live video** popups (suppressing duplicate Vivint popups for 60 s), instant PubNub doorbell alerts, alarm-mode filters, quiet hours, and multi-monitor popup placement on Windows.
- **Local DVR (TimeShift):** Rolling 5–60 minute local rewind buffer with pause, ±10 s seek, Go Live, and MP4 clip export (Windows).
- **Activity & Recordings:** Up to 100 recent events with camera/type/date filters, cached thumbnails, clip playback, PNG snapshots & MP4 clip export (Windows), and imported MP4 playback.
- **Desktop Extras:** Always-on-top pop-out camera windows, full screen with auto-hiding controls, keyboard shortcuts, remembered window size/monitor, and optional screenshot protection.
- **Privacy & Security:** Local encrypted sessions (Windows DPAPI / Android Keystore), 6-digit PIN with lockout and idle/sleep lock, `FLAG_SECURE` / content protection, and a local RTSP relay on desktop so camera passwords never appear on command lines.

---

## How to Install on Windows 10 / 11

**Requirements:** Windows 10 or 11 (64-bit) on the same local network as your Vivint cameras.

1. Open the [**Latest Windows Release**](https://github.com/RobbieSanders/vintlens/releases/latest) and download **`VintLens-Setup-x.y.z.exe`**.
2. Double-click the installer to run it.
   - *Note:* Community builds are unsigned, so Windows SmartScreen may show *"Windows protected your PC."* Click **More info → Run anyway** to continue.
3. Launch **VintLens**, sign in to your Vivint account, complete two-factor verification, and set a 6-digit PIN.
4. **Updating:** VintLens checks GitHub Releases automatically (or manually under **Settings › Account › Check for updates**). When an update is available, a yellow banner appears at the top — nothing downloads until you click **Download update**.

---

## How to Install on Android TV / Google TV

**Requirements:** Android TV / Google TV running **Android 8.0 (API 26) or newer** (Sony Bravia, NVIDIA Shield, Chromecast with Google TV, Onn 4K, Fire TV, etc.) on the same local network as your Vivint cameras.

### Option 1 — Using Your Phone (Easiest! No typing links with your TV remote)

Works from **Android phones or iPhones** over your home Wi-Fi:

1. **Download the APK on your phone:**
   - Open [**Latest Android TV Releases**](https://github.com/RobbieSanders/vintlens/releases?q=android-v&expanded=true) on your phone's browser and tap **`VintLens-vx.y.z.apk`** under the top release.
   - *(Tip: You can also open the [Latest Release](https://github.com/RobbieSanders/vintlens/releases/latest) page and tap the **Direct download: `VintLens-vx.y.z.apk`** link in the blue tip box at the top.)*
2. **Install a free transfer app on both your phone and TV:**
   - **LocalSend** (free, open-source, no ads — works on **iPhone, Android, Windows, Mac, and Android TV**) **or** **Send Files to TV** (Google Play Store).
3. **Send the APK from your phone to your TV:**
   - Make sure your phone and TV are on the **same Wi-Fi network**.
   - On your **TV**, open **LocalSend** (or **Send Files to TV**) and choose **Receive**.
   - On your **phone**, open the same app, tap **Send → File**, pick **`VintLens-vx.y.z.apk`** from your Downloads folder, and tap your TV.
4. **Install on your TV:**
   - Open the received **`VintLens-vx.y.z.apk`** file (either right inside the transfer app or using a TV file manager such as **File Manager+** or **FX**).
   - *First time only:* Android TV will prompt you to allow **Install unknown apps** for that app — turn it **ON**, press Back, and select **Install → Open**.

### Option 2 — Directly on Your TV (Downloader app, no phone or PC needed)

1. On your TV, open the **Google Play Store** and install **Downloader by AFTVnews**.
2. Allow Downloader to install apps:
   - Go to TV **Settings › Apps › Special app access › Install unknown apps** (on older Android TV: **Settings › Apps › Security & restrictions › Unknown sources**) and turn **ON** permission for **Downloader**.
3. Open **Downloader** and enter:
   ```
   https://github.com/RobbieSanders/vintlens/releases/latest
   ```
4. At the very top of the page, click the **Direct download: `VintLens-vx.y.z.apk`** link in the Android TV tip box.
5. When the download finishes, select **Install → Open**.

### Option 3 — USB Flash Drive

1. Download **`VintLens-vx.y.z.apk`** from [**Latest Android TV Releases**](https://github.com/RobbieSanders/vintlens/releases?q=android-v&expanded=true) onto a USB flash drive.
2. Plug the USB drive into your TV, open the APK with a TV file manager (**File Manager+** or **FX**), allow **Install unknown apps** if prompted, and select **Install**.

### Option 4 — ADB from a Computer (Fastest for frequent updates)

1. On your TV, enable **Developer options** (*Settings › System › About › click Android TV OS build 7 times*), then enable **USB debugging** / **Network debugging**.
2. Note your TV's IP address (*Settings › Network & Internet*) and run from your computer:
   ```sh
   adb connect <TV_IP_ADDRESS>
   adb install -r VintLens-v0.57.3.apk
   adb shell am start -n com.gathin.cameratest/.MainActivity
   ```

### First-Time Setup & Upgrading on TV

- **First launch:** Sign in to your Vivint account, complete verification, and set a 6-digit PIN. To show camera alert popups over YouTube, Netflix, or other apps, enable notifications under **Settings › Notifications** and allow **"Display over other apps"** when prompted.
- **Upgrading to a newer TV version:** Install the new APK directly **over** your existing app (`adb install -r` or clicking **Install** on the TV). **Do not uninstall VintLens first** — installing over the existing app keeps your Vivint session, PIN, camera order, AI zones, and notification settings.
- **Update alerts on TV:** VintLens checks GitHub Releases automatically and shows a banner on the dashboard (and in **Settings › Account › Updates**).

---

## Platform Status

| Platform | Status | Source |
| --- | --- | --- |
| **Windows 10 / 11 Desktop (Electron)** | Active & tested with real Vivint accounts | [`desktop/`](desktop/README.md) |
| **Android TV / Google TV** | Active & tested on Android TV / Sony Bravia | [`android-tv/`](android-tv/) |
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

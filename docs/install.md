# Installation

## Windows Desktop (Windows 10 / 11, 64-bit)

1. Open the [**Latest Windows Release**](https://github.com/RobbieSanders/vintlens/releases/latest) and download **`VintLens-Setup-x.y.z.exe`**.
2. Run the installer. If Windows SmartScreen warns that the build is unsigned, choose **More info → Run anyway**.
3. Open VintLens, sign in to your Vivint account, complete verification, and set a 6-digit PIN.
4. Future releases show a yellow update banner on the dashboard (and under **Settings › Account › Check for updates**). Nothing downloads until you click **Download update**.

---

## Android TV / Google TV (Android 8.0+)

Requires Android 8.0 (API 26) or newer on the same local network as your Vivint cameras.

**Where to find the APK (no searching required):**
- Direct filtered list: [**Latest Android TV Releases**](https://github.com/RobbieSanders/vintlens/releases?q=android-v&expanded=true)
- Or open the [**Latest Release**](https://github.com/RobbieSanders/vintlens/releases/latest) page and tap the **Direct download: `VintLens-vx.y.z.apk`** link in the Android TV tip box at the top.

### Option 1: Send from Your Phone (Android or iPhone — Easiest)

1. On your **phone**, download **`VintLens-vx.y.z.apk`** using either link above.
2. Install **LocalSend** (free, open-source — works on iPhone, Android, Windows, Mac, and Android TV) or **Send Files to TV** on both your **phone** and your **TV**.
3. Make sure your phone and TV are on the **same Wi-Fi network**.
4. Open the transfer app on your **TV** and select **Receive**.
5. Open the transfer app on your **phone**, choose **Send → File**, select **`VintLens-vx.y.z.apk`** from Downloads, and tap your TV.
6. On your **TV**, open the received APK (from the transfer app or a TV file manager like **File Manager+** or **FX**). If prompted, enable **Install unknown apps** for that app, then select **Install → Open**.

### Option 2: Directly on the TV (Downloader app)

1. Install **Downloader by AFTVnews** from the Google Play Store on your TV.
2. Enable **Install unknown apps** / **Unknown sources** for Downloader in TV Settings.
3. Open Downloader, go to `https://github.com/RobbieSanders/vintlens/releases/latest`, and click the **Direct download: `VintLens-vx.y.z.apk`** link in the Android TV tip box at the top.
4. Select **Install** when prompted.

### Option 3: USB Flash Drive

Copy `VintLens-vx.y.z.apk` to a USB drive, plug it into your TV, open it in a TV file manager (**File Manager+** or **FX**), grant **Install unknown apps** if prompted, and install.

### Option 4: ADB from a Computer

```sh
adb connect <TV_IP_ADDRESS>
adb install -r VintLens-v0.57.3.apk
adb shell am start -n com.gathin.cameratest/.MainActivity
```

### Upgrading & Setup Notes

- **Do not uninstall the previous VintLens app when upgrading.** Install the new APK directly over the existing one so your Vivint session, PIN, camera layout, AI zones, and notification settings remain intact. If Android rejects the signature, stop; do not remove your existing installation as a workaround.
- Open VintLens, sign in to your own Vivint account if needed, complete verification, and choose a PIN. Cameras are discovered dynamically. Never share your password, verification code, session token, or camera stream URL.
- Notifications are optional and depend on Vivint event history, TV firmware, and permission settings. To show popups over other apps, allow **Display over other apps** when prompted.

### Imported recording playback test

Export an MP4 using the official Vivint app, transfer it to the TV, open **Activity › Imported recordings** to create the folder, and copy the file into the displayed app-specific external recordings directory. Refresh and choose the clip. This is manual file playback only, not camera DVR retrieval. Remove test files afterward; older Android versions may expose app-specific external files to other apps granted storage access.

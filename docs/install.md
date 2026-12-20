# Installation

## Windows Desktop (Windows 10/11 x64)

1. Download the latest `VintLens-Setup-x.y.z.exe` from [GitHub Releases](https://github.com/RobbieSanders/vintlens/releases/latest).
2. Run the installer. If Windows SmartScreen warns that the build is unsigned, choose **More info → Run anyway**.
3. Open VintLens, sign in to your Vivint account, complete verification, and set a 6-digit PIN.
4. Future releases download automatically in the background and show a **Restart to update** banner on the dashboard (you can also check manually in **Settings › Account › Updates**).

---

## Android TV / Google TV (Android 8.0+)

The Android TV build requires Android 8.0 (API 26) or newer and local network reachability to your Vivint RTSP streams. Download the latest `VintLens-vx.y.z.apk` from the newest `android-v*` release on [GitHub Releases](https://github.com/RobbieSanders/vintlens/releases).

### Option 1: Directly on the TV (Downloader app)

1. Install **Downloader by AFTVnews** from the Google Play Store on your TV.
2. Enable **Install unknown apps** / **Unknown sources** for Downloader in TV Settings.
3. Open Downloader, go to `https://github.com/RobbieSanders/vintlens/releases`, open the latest **`VintLens for Android TV`** release, and select **`VintLens-vx.y.z.apk`**.
4. Select **Install** when prompted.

### Option 2: USB drive or file transfer app

Transfer `VintLens-vx.y.z.apk` to your TV via USB or *Send Files to TV*, open it in a TV file manager, grant **Install unknown apps** if prompted, and install.

### Option 3: ADB from a computer

```sh
adb connect <TV_IP_ADDRESS>
adb install -r VintLens-v0.56.5.apk
adb shell am start -n com.gathin.cameratest/.MainActivity
```

### Upgrading & Setup Notes

- **Do not uninstall the previous VintLens app when upgrading.** Install the new APK over the existing one so your Vivint session, PIN, camera layout, and notification settings remain intact. If Android rejects the signature, stop; do not remove your existing installation as a workaround.
- Open VintLens, sign in to your own Vivint account if needed, complete verification, and choose a PIN. Cameras are discovered dynamically. Never share your password, verification code, session token, or camera stream URL.
- Notifications are optional and depend on Vivint event history, TV firmware, and permission settings. To show popups over other apps, allow **Display over other apps** when prompted.

### Imported recording playback test

Export an MP4 using the official Vivint app, transfer it to the TV, open **Activity › Imported recordings** to create the folder, and copy the file into the displayed app-specific external recordings directory. Refresh and choose the clip. This is manual file playback only, not camera DVR retrieval. Remove test files afterward; older Android versions may expose app-specific external files to other apps granted storage access.

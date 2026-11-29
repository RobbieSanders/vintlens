# Installation

The Android build requires Android 8.0+ and compatible local Vivint RTSP streams. Use the APK from a trusted signed build. Once public releases are available, use the release APK rather than an Actions ZIP.

On a supported Android TV, transfer the extracted APK and permit installation from your chosen installer if prompted. Or use ADB from a trusted device:

```sh
adb install -r VintLens-v0.44.apk
adb shell am start -n com.gathin.cameratest/.MainActivity
```

Do not uninstall the previous Home Security app when upgrading with the same signature. If Android rejects the signature, stop; do not remove your existing installation as a workaround. Open VintLens, sign in to your own Vivint account if needed, complete verification and choose a PIN. Cameras are discovered dynamically. Never share your password, verification code, session token or camera stream URL.

Notifications are optional and depend on Vivint event history, TV firmware and permission settings. Motion detection itself remains a Vivint feature. The TV app's alerts are separate from phone push preferences when corresponding history events are available.

### Imported recording playback test

Export an MP4 using the official Vivint app, transfer it to the TV, open Activity > Imported recordings to create the folder, and copy the file into the displayed app-specific external recordings directory. Refresh and choose the clip. This is manual file playback only, not camera DVR retrieval. Remove test files afterward; older Android versions may expose app-specific external files to other apps granted storage access.

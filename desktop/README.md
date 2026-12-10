# VintLens for Windows

Extract the whole ZIP, open the VintLens folder and double-click VintLens.exe. Use a Windows x64 PC on the same network as your cameras. Java and the VLC player libraries are bundled.

Sign in with Vivint and enter your verification code if prompted. In Cameras, select a camera and choose Watch live. Switch SD or HD and toggle Audio in the player toolbar. In Activity, select a camera event and choose Play clip. Use the slider to seek through a recording. Refresh retrieves recent activity. System events have no camera clip.

Sign out or close the app to end your session. Credentials and tokens stay in memory. Recordings are downloaded to a temporary directory for playback and removed on normal stop or exit. A crash can leave a temporary clip in your Windows temp folder.

This first Windows build supports one live camera or recording at a time. The TV grid, rolling DVR, background alerts, local detection, and PIN settings are outside this build. Sign-in, discovery, recording retrieval, and camera privacy checks are ported from Android TV 0.55.

## Build

Use JDK 17 or newer and Maven 3.9. Run `mvn -f desktop/pom.xml package` from the repository root. For development with a locally installed compatible VLC 3 runtime, launch `java -jar desktop/target/VintLens.jar`.

To build the Windows ZIP, install Python 3.10+ and Go and run `python desktop/package.py windows-x64-jre.zip videolan.libvlc.windows.3.0.21.nupkg VintLens-Windows-x64.zip`. Supply an Eclipse Temurin Windows x64 JRE 21 ZIP and the VideoLAN.LibVLC.Windows 3.0.21 NuGet package. The launcher is cross-compiled for Windows.

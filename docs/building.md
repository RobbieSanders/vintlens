# Building the Android application

The standalone GitHub Actions workflow **Build VintLens Android APK** uses JDK 17, Android SDK 35, Gradle 8.9 and Android Gradle Plugin 8.5.2. No files from an external project are required. Run it manually from Actions on the main branch. Unit tests run before packaging.

## Signing existing installations

Add the existing repository Actions secret named `HOME_SECURITY_SIGNING` to this repository. Use the original private JSON signing bundle containing `keystore` (base64 PKCS12) and `password`. The alias is `home-security`. Do not generate a replacement key if you intend to update an existing installation. Do not share the bundle in chat, commit it, or print it in logs. GitHub does not reveal the value of an already stored secret; use your offline original. If unavailable, stop and recover it before distributing an update.

The workflow restores signing material in the temporary runner directory, masks the password and deletes the temporary keystore after the build. It fails if the secret is absent. The app ID remains `com.gathin.cameratest` and versionCode increments from 13 to 14 for update compatibility. Preferences and Android Keystore identifiers are unchanged.

For a local build with Gradle 8.9 installed, configure the existing private signing environment variables `HOME_SECURITY_KEYSTORE` and `HOME_SECURITY_STORE_PASSWORD` securely, then run:

```sh
gradle -p android-tv --no-daemon testReleaseUnitTest assembleRelease
```

Download the workflow artifact and extract its APK. The initial migration uses an artifact, not a public GitHub Release. The source is independently hosted; migration imports the source snapshot rather than the unrelated repository history.

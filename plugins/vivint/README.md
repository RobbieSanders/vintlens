# Vivint Connector Plugin for ArgusView (Unofficial)

> **Independent community plugin — not affiliated with, endorsed by, or supported by Vivint or its affiliates.**

This free standalone connector plugin adds Vivint camera support (local LAN RTSP HD/SD streams, two-step verification, 30-day renewable sign-in, cloud event history, recorded clips, and real-time doorbell alerts) to **ArgusView** without bundling any Vivint code inside the core desktop binary.

## Build
```bash
npm install
npm run build
```
Outputs a self-contained plugin folder in `plugins/vivint/dist/` (`manifest.json` + `index.cjs`).

## Install into ArgusView
1. Open **ArgusView → Settings → Camera sources → Connector plugins**.
2. Click **Import folder** and choose `plugins/vivint/dist/` (or zip it and choose **Import .zip**).
3. **Vivint** immediately appears under **Add camera source** with native sign-in and 2FA.

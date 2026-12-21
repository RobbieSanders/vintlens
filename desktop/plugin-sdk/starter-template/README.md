# ArgusView Connector Plugin Starter Template

Use this template to build a standalone camera connector plugin (e.g., Ring, Wyze, Eufy, UniFi Protect, Google Nest, or custom NVR) that runs inside ArgusView's isolated plugin host (`apiVersion: 1`).

## Key Rules
1. **No UI code:** Return declarative form fields from `setupSchema()`, and ArgusView renders the native setup and 2FA screens.
2. **No disk secret writes:** Store tokens exclusively via the `secrets` (`SecretStore`) argument — ArgusView encrypts them with Windows DPAPI.
3. **Standard `ProviderCamera` output:** Return RTSP, HLS, MJPEG, or WebRTC streams plus accurate `capabilities` (set `continuousStream: false` for battery cameras so ArgusView automatically uses Snapshot Tile + Click-to-Live + Auto-Sleep mode).

## Validate Locally
```bash
node ../harness.mjs .
```

## Install into ArgusView
Open **Settings → Camera sources → Connector plugins** and choose **Import folder** (or zip this folder and choose **Import .zip** / publish on GitHub Releases for **Install from URL**).

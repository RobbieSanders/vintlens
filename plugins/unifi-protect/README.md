# UniFi Protect Connector Plugin for ArgusView

Free, independent, unofficial community connector plugin for Ubiquiti UniFi Protect consoles (UDM Pro / SE / Max, UNVR / UNVR Pro, Cloud Key+, UCG Max/Fiber).

## Features
- **Official Integration API v1 (Protect 5.x+, recommended):** Paste your local API Key from *Protect → Settings → Control Plane → Integrations*. Automatically discovers every camera, enables High/Medium RTSPS streams if needed, fetches snapshots, and streams real-time doorbell/person/vehicle/animal push alerts over local LAN WebSocket.
- **Classic Local UniFi OS Account (Protect 2.x–5.x):** Sign in with a local-only UniFi account to import all RTSPS-enabled cameras plus local NVR event history and event thumbnails.
- **100% Local LAN:** Runs directly against your UniFi Console on your local network with zero cloud relays.

## Build & Pack
```bash
npm test
npm run pack
```
Produces `dist/unifi-protect.avplugin`.

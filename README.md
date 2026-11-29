# VintLens

**Your home. Always in sight.**

Independent, free, experimental Vivint camera viewer for smart TVs, developed by [@1TickRob](https://x.com/1TickRob). No ads or subscriptions. Not affiliated with, endorsed by, or supported by Vivint.

## Android TV / Google TV

Version 0.34 improves recording reliability with a bounded transient retry, reuses transport connections without caching authorization, reports stage timings, groups developer diagnostics, adds bounded Activity thumbnails, camera/event playback titles, speed controls, Go live, and experimental recorded or snapshot popup previews with live fallback. Continuous DVR remains unsupported. Version 0.33 adds experimental authenticated historical clip URL retrieval via the public vivintpy Beam GetLegacyHistoryClipURL schema and the documented legacy REST route only if gRPC is unimplemented. It requests only existing signed-in history events after camera authorization, sends access credentials only to Vivint, and uses the unchanged returned trusted media URL. Continuous DVR retrieval remains unsupported. Version 0.32 adds on-demand event snapshot retrieval using the original account-provided Wasabi thumbnail link after current camera authorization, classifies signing formats without exposing values, and accepts independently supplied signed MP4 links matching event metadata. It does not derive links by modifying thumbnail signatures or resolve opaque tokens. Version 0.31 identifies registrable thumbnail service domains, bounded provider and clip-type labels, HD reference shapes, and exact filename relationships without exposing full URLs or contacting new endpoints. Version 0.30 adds a focused read-only recording retrieval investigation, including nested event metadata schema, reference shapes, storage categories and bounded clip-length summaries. It does not implement filename resolution or continuous DVR access. Version 0.29 classifies clip references without exposing their values and supports experimental direct event playback only for trusted Vivint HTTPS MP4 links already supplied by signed-in history, with fresh camera authorization and private temporary caching. Filename-only references and continuous DVR retrieval remain unsupported. Version 0.28 adds PIN-gated playback of user-exported MP4 clips in Activity with pause, seek, ten-second rewind/forward, and muted-by-default audio. No automatic onboard DVR or cloud recording retrieval is implemented. Version 0.27 adds an opt-in, account-scoped, read-only PubNub doorbell subscription based on the public vivintpy integration and PubNub Subscribe V2 documentation. It verifies camera identity and current alarm state using Vivint before delivery, retains history polling for all other events and fallback, and reports aggregate diagnostics. Recorded playback remains unavailable. Version 0.26 avoids network-lock waits for valid preview inventory cache hits, adds optional software preview decoding and a lower preview buffer, guards against stray Back releases, and reports cache and remote focus diagnostics. Version 0.25 adds selectable 15/30/60-second history polling (15 seconds experimental default), separate event retrieval and popup latency measurements, and a preview source preference with explicitly labeled live fallback. Recorded retrieval remains unavailable. Version 0.24 adds a short session-bound in-memory camera inventory cache, truthful preview loading and timing, and expanded recording event metadata diagnostics. Automatic recorded clip retrieval is not yet implemented. Version 0.23 adds bounded popup preview layout, dismissal countdown, separate test duration, in-app dismissal, manual-only camera opening, interactive Dismiss/View live buttons by default, and a read-only event recording field report (no clip playback yet). Version 0.22 waits for advancing preview frame statistics before optional automatic camera opening, adds configurable preview countdown and event delivery latency diagnostics. Version 0.21 defaults to passive cross-app popups, uses TextureView for experimental previews, and reports popup lifecycle and preview diagnostics. Version 0.20 adds notification profiles, per-camera filters, quiet hours, adjustable overlay layout, optional sound, experimental authorized muted preview and auto-view, notification decision history, persistent deduplication, activity filters, backoff and low-memory mode. Version 0.19 changes notification priority based on the current alarm mode (Disarmed, Armed Stay or Armed Away). Version 0.18 adds configurable notification duration (default three minutes) and one-alert priority suppression. Version 0.17 recognizes additional doorbell phrases and reports alert filtering and safe event categories. Version 0.16 adds timezone-free history timestamp parsing, a configurable timezone assumption and timestamp-format diagnostics, alongside 0.15's person alerts and automatic activity refresh. Live camera playback on the developer's Sony was verified on 0.14; real event delivery and 0.28 device testing remain pending. Android 8.0 (API 26) or newer is required. Sign in to your own Vivint account, complete verification, create a PIN and view compatible local cameras. Your TV must be able to reach the local RTSP streams returned by your account.

- Automatic camera discovery; SD/HD live video, audio and four-camera dashboard.
- Remote-friendly navigation and docked or floating controls.
- Local encrypted session, configurable PIN prompts and optional read-only event notifications.
- No developer-operated analytics or video upload service. Native recorded playback is not implemented.

## Platforms

| Platform | Status |
| --- | --- |
| Android TV / Google TV | VintLens 0.14 verified by developer on Sony Bravia Android 9; 0.28 event testing pending |
| Fire OS (Android-based Fire TV) | Candidate; untested |
| Samsung Tizen | Planned playback feasibility research |
| LG webOS | Planned |
| Roku | Planned |
| Amazon Vega OS | Planned |

Other operating systems do not run the Android APK. Streaming, notifications and installation methods may differ. No support is promised until verified on real hardware.

## Install and develop

See [installation](docs/install.md), [compatibility](docs/compatibility.md), [building](docs/building.md), and [platform roadmap](docs/roadmap.md). Public release distribution is not yet configured. The standalone Android source is under `android-tv/`.

## Legal and safety

Free of charge, provided as is without warranties to the extent allowed by law. Use only authorized accounts and cameras; follow service terms and applicable law. Not a substitute for official alarm monitoring, emergency response or critical security decisions. API access and compatibility can change without notice. See [third-party notices](android-tv/app/src/main/assets/licenses/THIRD-PARTY.txt). A complete redistribution and service-terms review remains pending before public release.

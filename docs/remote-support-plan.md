# Remote support in Polaris - research and phased plan

Status: P0 (wire format and end-to-end encryption) and P1 (server side) are
built. Most of P2-P4 (consent, always-visible indicator and Stop, view and
Windows-only control) are built too, through two entry points: Chat,
controlling a screen shared in a call, and the app's own code/invite flow -
Polaris desktop's "Get help", the web app's "Help someone", and guests with no
account - see "Implementation notes" at the end. Written 2026-12-13
against `main` (7ed7094b7b75). Every path below is on main.

Projects studied are referred to by label (G1, R1, M1...). Repo rule: no
third-party names here.

## 1. The ask, as requirements

| #   | Requirement                                                                                                                                    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Help any computer that has Polaris desktop: a friend, a customer, your own office PC. Nothing to install beyond Polaris desktop.               |
| Q2  | Windows, macOS, Linux (X11 and Wayland).                                                                                                       |
| Q3  | Attended: one-time code, accept prompt on the helped machine, view-only vs control, end any time, always-visible indicator.                    |
| Q4  | Unattended for own (and org) devices.                                                                                                          |
| Q5  | Over 443 through the Polaris server; peer to peer when possible; works from outside home with zero operator setup, both editions, retroactive. |
| Q6  | Viewer in the browser and in Polaris desktop.                                                                                                  |
| Q7  | Audit log, org and instance permissions, rate limits.                                                                                          |
| Q8  | End-to-end encrypted stream, PQ-safe key exchange (hybrid ML-KEM).                                                                             |
| Q9  | No idle weight: everything heavy starts on demand.                                                                                             |
| Q10 | Every feature and performance technique the studied projects have, or a stated reason why not.                                                 |

## 2. What Polaris already has

| Piece                               | What it does today                                                                                                                                                                                                                                                                                                                      | Where (on main)                                                                                                                                                                                                                              | Reuse for remote support                                                                                                                                                                    |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Remote desktops app                 | Clientless gateway: browser opens RDP (Rust RDP client compiled to WASM) and VNC (JS VNC client) to computers the server can reach. Computers, import of `.rdp`, shared/personal sealed sign-ins, share dialog grants, connection log, reach checks, cloud power on/off. "Agent on the PC (reverse connection)" is listed as not built. | `dashboard/apps/remote-desktops/` (actions, model, screens: `session-screen.tsx`, `keyboard-capture.ts`, `viewport-fit.ts`, `activity-screen.tsx`), doc `docs/remote-desktops.md`                                                            | Home for the feature: same app, new protocol kind "Polaris desktop", same list, sharing, log, session chrome (full screen, keyboard capture, viewport fit, phone keyboard, touch gestures). |
| Permissions                         | `remote-desktops.use`, `remote-desktops.manage`; org roles add `remote-desktops.view`, `remote-desktops.connect`; per-computer `AccessGrant` capability `connect` with date range, weekly window, use count.                                                                                                                            | `dashboard/apps/remote-desktops/src/lib/access.ts`, `own-permission.ts`, `dashboard/apps/web/src/lib/access/org-resources.ts`, migrations `20290214000300_remote_desktops_org_scope`, `20290219000100_org_resource_grants`                   | Extend with new capabilities; unattended devices become grantable computers.                                                                                                                |
| Desktop gateway (server)            | Ticketed (HMAC, 60 s, single use) RDCleanPath + VNC byte relay in the WebSocket sidecar, both editions, under the existing `/api/deploy/ws` edge router (priority 100). Events back to the web app over loopback.                                                                                                                       | `dashboard/apps/web/desktop-gateway.mjs`, `desktop-gateway-service.mjs`, `rdcleanpath.mjs`, `ws-server.mjs`, `src/lib/remote-desktops-host.ts`, `src/app/api/deploy/remote-desktop/route.ts`                                                 | Ticket pattern, event reporting, standing check (banned account loses live sessions).                                                                                                       |
| Terminal remote-control relay       | Device keeps ONE outbound socket to the instance (`?role=instance`), controllers/viewers attach; multi-node forwarding via `pg_notify`; per-socket rate, byte-rate metering, frame caps, hello deadline, one-shot viewer ticket in `Sec-WebSocket-Protocol`.                                                                            | `dashboard/apps/web/terminal-relay.mjs`, Rust side `clients/terminal/crates/polaris_relay/src/lib.rs`                                                                                                                                        | The template for the support relay: same shape, new path `/api/deploy/ws/support`.                                                                                                          |
| Desktop loopback gateway            | "Direct from this computer": Polaris desktop dials RDP/VNC itself through the person's own network, origin-bound one-time tickets.                                                                                                                                                                                                      | `clients/desktop/src/main/remote-desktop-gateway.ts`, `remote-desktop-electron.ts`, `src/shared/remote-desktop.ts`                                                                                                                           | Ticket/origin binding pattern for IPC between page and main process.                                                                                                                        |
| Polaris desktop                     | Desktop app on the desktop runtime; screen/window picker and capture for calls (`desktopCapturer`, system audio on Windows), keyboard capture hook (Windows low-level hook via PowerShell helper), screen-lock detection, device identity header (hashed machine id), deep links, tray, login item, auto update.                        | `clients/desktop/src/main/screen-share.ts`, `permissions.ts` (display-capture, loopback), `keyboard-hook.ts`, `plugins/screen-lock.ts`, `device-headers.ts`, `deep-links.ts`, `tray.ts`, `login-item.ts`, `updates.ts`, `entitlements.plist` | Capture, picker, permission gate, presence of the device, deep link `polaris://` for "open this support code".                                                                              |
| On-demand signed plugins            | Device plugins: Ed25519-signed catalog, SHA-256-pinned packages, downloaded only on install, run in a utility process of the desktop runtime under a supervisor with backoff; nothing loaded idle.                                                                                                                                      | `clients/desktop/src/main/plugins/` (`catalog.ts`, `signature.ts`, `packages.ts`, `supervisor.ts`, `manager.ts`), `clients/device-plugins/`, CI `.github/workflows/device-plugins.yml`                                                       | Delivery channel for the native input helper and the optional native performance engine (Q9).                                                                                               |
| Native input/screenshot code (Rust) | `computer_use`: mouse/keyboard injection and screenshots for Windows (SendInput), macOS (CGEvent, window-targeted), Linux X11 (XTEST) and Wayland (portal session, keysyms).                                                                                                                                                            | `clients/terminal/crates/computer_use/`                                                                                                                                                                                                      | Base of the input helper; no need to write injection from scratch.                                                                                                                          |
| Calls                               | The call media server (SFU, host network) started with the stack; signaling over the edge path on 443; media needs forwarded UDP ports (and a watcher restarts the server when the public address changes). Call E2EE: per-call AES-GCM frame key wrapped with P-256 ECDH.                                                              | `dashboard/apps/web/src/lib/chat/call-server.ts`, `call-edge.ts`, `call-address-watch.ts`, `call-e2ee.ts`                                                                                                                                    | Not the primary path (media ports are the operator's router rule). Optional UDP relay tier later. Lesson: signaling on 443 works everywhere; UDP does not.                                  |
| PQ crypto                           | X-Wing (X25519 + ML-KEM-768) hybrid HPKE envelopes, account keys, MLS hybrid suite in Rust core; SPAKE2 over Ed25519 in the desktop (ADB pairing); OPAQUE in WASM.                                                                                                                                                                      | `dashboard/packages/chat-crypto/src/hybrid-envelope.ts`, `account-key.ts`, `crates/polaris-core` (mls), `clients/desktop/src/main/adb-spake2.ts`, `crates/polaris-core-opaque-wasm`                                                          | The handshake: X-Wing KEM + code-bound PAKE, no new crypto dependency.                                                                                                                      |
| Userspace tunnel                    | TCP/UDP port forwarding with no TUN, no privileges.                                                                                                                                                                                                                                                                                     | `crates/polaris-tunnel`                                                                                                                                                                                                                      | Not needed for support; noted as an alternative transport that was rejected (needs a peer port).                                                                                            |
| hostd                               | Full-edition Rust daemon: compose deploys, networks, updates. Not exposed to the browser; absent in the limited edition.                                                                                                                                                                                                                | `crates/polaris-hostd/`                                                                                                                                                                                                                      | Not used: the feature must work in both editions (same reasoning the gateway doc gives).                                                                                                    |
| Audit, rate limits                  | Instance audit log; generic rate limiter.                                                                                                                                                                                                                                                                                               | `dashboard/apps/web/src/lib/audit-service.ts`, `rate-limit-service.ts`, `AuditLog` model in `dashboard/packages/db/prisma/schema.prisma`                                                                                                     | Every support event; code issue/redeem limits.                                                                                                                                              |

How remote access works today: only outbound from the server (or from the
viewer's own desktop) to an RDP/VNC listener the operator enabled on the target,
reached directly, through an SSH jump host, or through a mesh VPN connector.
Nothing runs on the target, so there is no attended mode, no consent prompt,
no reach behind NAT without a VPN, and nothing for macOS/Linux machines that do
not run an RDP/VNC server.

## 3. Research summary per project

All of these are read only; none was built or run.

### G1 - clientless HTML5 gateway (Apache-2.0)

- Architecture: a native proxy daemon speaks RDP/VNC/SSH/telnet/kubernetes to
  targets inside the network and translates to its own text drawing protocol;
  a web app tunnels that over WebSocket (HTTP fallback) to a JS client. No
  agent; the gateway must reach the target.
- Features: connection sharing (share profiles, read-only joins), session
  recording in its own format plus an offline encoder to video and in-browser
  playback, SFTP/drive file transfer, audio in/out, printing as PDF, clipboard,
  dynamic resize, TOTP/SSO/LDAP, per-connection parameters and per-user tokens,
  Wake-on-LAN before connect, history.
- Perf: server-side encoding to PNG/JPEG/WebP tiles with dirty-rect updates,
  lossy when bandwidth is low; latency higher than a video codec on motion.
- Polaris already matches its core (phase 1 parity table in
  `docs/remote-desktops.md`); missing: recording, sharing a live session,
  drive/audio/printing, WoL.

### R1 / R1s - Rust self-hosted remote-support suite (AGPL-3.0)

- Architecture: an ID/rendezvous server and a relay, each on its own
  dedicated ports (TCP, UDP and WebSocket). Each device registers
  its ID and public key; the controller asks rendezvous; UDP hole punching
  (NAT type test), then TCP/LAN direct, then relay. Newer code adds a WebRTC
  data-channel transport and a reliable-UDP protocol.
- Crypto: signed X25519 key exchange (server signs its ephemeral
  key with the device's long-term key, versioned),
  then secretbox (XSalsa20-Poly1305) on every frame. Classic only, not PQ.
- Codecs: VP8/VP9 and AV1 (software libraries), H.264/H.265 through GPU vendor encoders
  and the OS media APIs and Android MediaCodec; "vram" path keeps the captured
  GPU texture on the GPU into the encoder on Windows (zero copy); I444 chroma
  for text; decoder capabilities negotiated between the two ends.
- QoS: fps 1..120, start at 15 and accelerate;
  bitrate as a ratio of a quality baseline (0.1-40x); RTT measured with
  delay round trips; 150 ms threshold; adjust every 3 s; a "dynamic
  screen" test before raising quality; guard against oscillation (a restored
  level that congests again within 5 samples is lowered); per-viewer limits,
  the encoder follows the slowest. "Static refresh": once the screen is still,
  send a higher-quality frame so text sharpens.
- Features (from its wire protocol and permission flags): keyboard (map /
  translate / legacy modes), mouse, touch and pen, clipboard incl. files
  (cliprdr-style), file transfer with resume and digest, multi-monitor (switch,
  capture several), virtual displays, resolution change, audio, voice call,
  chat, camera view, terminal, TCP port forward, remote printer, screenshot,
  recording (WebM/MP4), privacy mode (Windows: exclude-from-capture overlay,
  magnifier, top-most window, virtual display; macOS variant), block input,
  lock after session end, restart remote, elevation request, switch sides,
  2FA, trusted devices, approval mode (password / click / both), one-time
  rotating temporary password, permanent password, IP allow list, whiteboard,
  plugins, address book and audit/access control only in the paid server.
- OS permissions: macOS checks Screen Recording (`CGPreflightScreenCaptureAccess`)
  and Accessibility (`AXIsProcessTrustedWithOptions`) and walks the user to the
  settings panes; Windows installs a SYSTEM service that launches the capture
  process on the active session's desktop, so UAC prompts, the lock screen and
  Ctrl+Alt+Del (`SendSAS`) work; portable (not installed) mode asks once for
  elevation to get the same for that session; Linux Wayland uses the desktop
  portal (ScreenCast + RemoteDesktop) with restore tokens, or uinput as root;
  X11 via XTEST/XShm.
- Web client exists for the paid tier; open web client limited.

### M1 - mesh device management (Apache-2.0)

- Architecture: a Node server; an agent (C) holds one outbound TLS WebSocket
  on 443 to the server; desktop, terminal, files are relayed through the server, with optional WebRTC upgrade to a direct path. A no-install
  "assistant" binary with the server's settings embedded lets a user request
  help; it runs as the user, so it cannot see the secure desktop.
- Remote desktop: JPEG/PNG tile encoding with quality, scaling and frame-rate
  limits chosen by the viewer; keyboard input modes; multi-monitor switch.
- Consent: per device group flags - notify, prompt for consent (with the
  helper's real name and picture), and a privacy bar the helper cannot remove,
  with a red X that ends the session; same flags for terminal and files.
- Features: device groups, sharing links for guests with time limits, out-of-band
  management on business chipsets, Wake-on-LAN through other agents on the same LAN, session
  recording, 2FA, events/audit log, terminal, file manager, chat/message box.

### B1 - browser-first low-latency host (MIT)

- Architecture: host binary serves WebTransport/HTTPS on the user's mesh VPN;
  from anywhere a WebRTC path introduced by a small signaling service, signed
  by the host so the service cannot impersonate it; self-hostable signaling +
  TURN.
- Pipeline: capture only on change, zero copy (macOS ScreenCaptureKit
  IOSurface; Linux portal screen stream or X11 MIT-SHM+DAMAGE; Windows DXGI
  duplication) -> hardware H.264, low-latency rate control, no B-frames,
  keyframes on demand -> video/audio as unreliable datagrams, input/clipboard/
  files on reliable streams -> browser hardware decode in a Worker to an
  OffscreenCanvas; per-frame checksum, corrupted frame -> keyframe request;
  about 20 ms claimed. Sharp-text mode: HEVC 4:2:2 in motion, lossless 4:4:4
  still picture. Up to 120 fps, wide color.
- Features: quick support (code read aloud, nothing stays installed), one-time
  and limited links (view-only, no files, no clipboard, time box, ask each
  time, passkey), chat, drawing on screen, privacy screen, every display with
  live previews, device as extra display, audio both ways, file browser,
  WoL, restart, game controllers, relative mouse, per-machine key remapping,
  notifications for connection requests, agent (MCP) control.
- Windows realities (its platform notes): a SYSTEM helper service is what
  makes the lock screen, UAC prompts, elevated windows (UIPI) and sign-in after
  restart work; without it those are out of reach.

### W1 - tablet as input device, Rust (AGPL-3.0)

- Host serves a web page (HTTP + WebSocket); H.264 via a media library, Linux GPU video acceleration/GPU
  vendor encoders optional; multi-touch and pen pressure via uinput; mirror a
  chosen monitor or window; QR code to open the URL.

### S1 - GPU HTML5 desktop streaming (MPL-2.0)

- Server pipeline with zero-copy GPU encode, WebRTC or WebSocket transports to
  a browser; two-way clipboard incl. images; gamepad; microphone and webcam
  from the browser; automatic GPU selection. Container/HPC focus.

### X1 / X2 - Rust RDP stack and gateway (MIT OR Apache-2.0)

- X1 is already Polaris's RDP client (WASM). Also has a server crate.
- X2: token-provisioned relay (RDCleanPath), credential injection so the
  password never reaches the browser, traffic inspection, recording. Polaris
  phase 1 already follows its ticket model.

### A1 - Rust gateway in front of a proxy daemon (Apache-2.0)

- OIDC SSO with group->role mapping, credentials from a secrets vault never
  reaching the browser, CIDR allow lists per protocol, per-entry clipboard DLP,
  recording with playback and rotation, share links view-only or collaborative,
  admin shadowing, single-use WebSocket tickets from an API, LUKS-encrypted
  per-session drive, session thumbnails.

### F1 - Rust WebRTC remote control, Windows (AGPL-3.0-only)

- Self-hosted server: HTTPS admin, WSS presence and session coordination,
  TURN credentials and optional built-in STUN/TURN; media end to end over
  WebRTC (DTLS-SRTP), server never re-encodes.
- Attended: 9-digit device number + verification code / local confirm / both,
  guest assistance; recents and favorites; LAN discovery and direct pairing.
- H.264/H.265/AV1 hardware and software, HDR, multi-monitor, virtual display,
  local scaling without changing the remote resolution, microphone and
  virtual audio device, clipboard, file transfer, drag and drop, annotation,
  TCP/UDP port forward, power actions and WoL, unattended service, audit log,
  admin 2FA, browser remote desktop in the web console.

### L1 - Linux low-latency streaming (GPL-3.0)

- 3-5 ms claimed on LAN; H.264/H.265/AV1 on any GPU; controllers with rumble;
  pointer lock; 6-digit PIN pairing on first contact, then devices remember
  each other; approve each connection unless "let paired devices in";
  pairing password when nobody is at the computer; remote via the user's mesh
  VPN only.

### Q1 - Wayland-native RDP server on X1 (BSL-1.1)

- One route per compositor family (GNOME, KDE, wlroots) via portal screen stream;
  H.264 AVC420/AVC444 over the RDP graphics pipeline with hardware encode by
  default; progressive codec for clients without H.264; RDP UDP transport;
  survives screen lock and session loss; failed sign-ins rate-limited per
  address and account.

### E1, Z1 (GPL-3.0)

- E1: portal server + relay server, E2E encryption, GPU acceleration, 4K60;
  early stage.
- Z1: H.264/H.265 via a media library with hardware encoders, broker, seamless
  (per-window) mode.

### Known only from prior knowledge, not opened here

- K1 game-streaming host/client (GPL-3.0): GPU vendor encoders, Reed-Solomon
  FEC over UDP, frame pacing, HDR, 4:4:4, very low latency on LAN; pairing PIN.
- K2 WebRTC virtual browser (Apache-2.0): multi-user, control hand-off.
- K3 web-native VNC fork (GPL-2.0): per-region dynamic quality, WebP/QOI,
  DLP (clipboard limits, watermark).
- K4 attended-support web app (GPL-3.0): code-based instant sessions, no
  install agent for quick support.
- K6 RDP library in C (Apache-2.0): RDP graphics pipeline, AVC444.

## 4. Feature ledger

Legend: Y = has it, P = partial, - = no, ? = not verified. Polaris column:
H = have, Pa = partial, M = missing. "Plan" names the phase that delivers it.

| Feature                                                     | G1              | R1                               | M1                | B1             | F1       | A1              | L1      | Q1          | Polaris                               | Plan                                                      |
| ----------------------------------------------------------- | --------------- | -------------------------------- | ----------------- | -------------- | -------- | --------------- | ------- | ----------- | ------------------------------------- | --------------------------------------------------------- |
| Agent/host on target, outbound to server                    | -               | Y                                | Y                 | Y              | Y        | -               | Y       | -           | M                                     | P2                                                        |
| ID/rendezvous server                                        | -               | Y                                | Y                 | Y              | Y        | -               | Y       | -           | M (instance is it)                    | P1                                                        |
| Relay over 443/WSS                                          | Y (gateway)     | Y (own port, not 443 by default) | Y                 | P (TURN)       | Y (TURN) | Y               | -       | -           | Pa (RDP/VNC gateway only)             | P1                                                        |
| P2P / hole punching                                         | -               | Y                                | Y (WebRTC)        | Y              | Y        | -               | Y (VPN) | -           | M                                     | P5                                                        |
| LAN direct / discovery                                      | -               | Y                                | P                 | Y              | Y        | -               | Y       | -           | Pa (mDNS for TV)                      | P5                                                        |
| E2E encryption                                              | -               | Y (classic)                      | P (TLS to server) | Y              | Y (DTLS) | -               | Y       | TLS         | M                                     | P0                                                        |
| PQ key exchange                                             | -               | -                                | -                 | -              | -        | -               | -       | -           | M (crypto exists)                     | P0                                                        |
| Attended one-time code                                      | -               | Y                                | Y (assistant)     | Y              | Y        | -               | Y (PIN) | -           | Pa (sealed in a call, never shown)    | P2                                                        |
| Accept prompt with helper identity                          | -               | Y                                | Y                 | Y              | Y        | -               | Y       | -           | Pa (call tile only)                   | P2                                                        |
| Always-visible indicator, end button                        | -               | Y                                | Y (privacy bar)   | Y              | ?        | -               | ?       | -           | Pa (call control, Windows only)       | P2                                                        |
| View-only vs control                                        | Y               | Y                                | Y                 | Y              | ?        | Y               | -       | -           | Pa                                    | P2/P4                                                     |
| Granular permissions (keyboard, clipboard, files, audio...) | P               | Y                                | Y                 | Y              | ?        | P               | -       | -           | M                                     | P4/P7                                                     |
| Unattended                                                  | Y               | Y                                | Y                 | Y              | Y        | Y               | Y       | Y           | Pa (RDP/VNC only)                     | P8                                                        |
| Address book / device list                                  | Y               | P (paid)                         | Y                 | Y              | Y        | Y               | Y       | -           | H (computers)                         | P8                                                        |
| HW encoding                                                 | -               | Y                                | -                 | Y              | Y        | Y (passthrough) | Y       | Y           | M                                     | P3/P11                                                    |
| Codecs H.264/H.265/AV1/VP9                                  | -               | Y                                | -                 | Y              | Y        | Y               | Y       | Y           | M                                     | P6                                                        |
| Zero-copy capture->encode                                   | -               | Y                                | -                 | Y              | ?        | -               | Y       | Y           | M                                     | P11                                                       |
| Capture only on change                                      | Y (dirty rects) | Y                                | Y                 | Y              | ?        | -               | ?       | Y           | M                                     | P6                                                        |
| Adaptive fps/bitrate from RTT                               | P               | Y                                | P                 | Y              | ?        | -               | ?       | Y           | M                                     | P6                                                        |
| Sharp still frame / 4:4:4                                   | -               | Y                                | -                 | Y              | ?        | -               | -       | Y (AVC444)  | M                                     | P6/P11                                                    |
| Keyframe on demand, frame checksum                          | -               | Y                                | -                 | Y              | ?        | -               | ?       | ?           | M                                     | P6                                                        |
| Cursor sent separately                                      | Y               | Y                                | Y                 | Y              | ?        | Y               | ?       | Y           | M                                     | P6                                                        |
| Web client                                                  | Y               | P                                | Y                 | Y              | Y        | Y               | -       | -           | H (for RDP/VNC)                       | P3                                                        |
| Desktop client                                              | -               | Y                                | P                 | P              | Y        | -               | Y       | any RDP     | Pa (webview)                          | P3                                                        |
| Mobile viewer                                               | Y (web)         | Y                                | Y (web)           | Y              | ?        | Y               | -       | any RDP     | Pa (webview)                          | P12                                                       |
| Clipboard text/images                                       | Y               | Y                                | Y                 | Y              | Y        | Y               | ?       | Y           | H (RDP/VNC)                           | P7                                                        |
| Clipboard files                                             | -               | Y                                | -                 | Y              | ?        | -               | -       | Y           | M                                     | P7                                                        |
| File transfer                                               | Y               | Y                                | Y                 | Y              | Y        | Y               | -       | -           | M                                     | P7                                                        |
| Multi-monitor                                               | Y               | Y                                | Y                 | Y              | Y        | Y               | Y       | Y           | M (RDP not wired)                     | P3/P10                                                    |
| Audio out / mic in                                          | Y               | Y                                | -                 | Y              | Y        | ?               | Y       | Y           | M                                     | P7                                                        |
| Chat                                                        | -               | Y                                | Y                 | Y              | ?        | -               | -       | -           | M (Chat app separate)                 | P7                                                        |
| Annotation / drawing                                        | -               | Y                                | -                 | Y              | Y        | -               | -       | -           | M (annotate overlay exists for calls) | P10                                                       |
| Privacy mode / blank screen                                 | -               | Y                                | -                 | Y              | ?        | -               | -       | -           | M                                     | P9                                                        |
| Block remote input                                          | -               | Y                                | -                 | ?              | ?        | -               | -       | -           | M                                     | P9                                                        |
| Lock after session end                                      | -               | Y                                | -                 | ?              | ?        | -               | -       | -           | M                                     | P9                                                        |
| Secure desktop / UAC / lock screen                          | n/a             | Y (service)                      | Y (agent)         | Y (service)    | Y        | n/a             | -       | Y           | M                                     | P8                                                        |
| Session recording                                           | Y               | Y                                | Y                 | Y              | ?        | Y               | -       | -           | M                                     | P10                                                       |
| Live session sharing / shadow                               | Y               | Y (multi conn)                   | Y                 | Y              | Y        | Y               | -       | -           | M                                     | P10                                                       |
| Wake-on-LAN                                                 | Y               | Y                                | Y                 | Y              | Y        | -               | -       | -           | M (cloud power only)                  | P9                                                        |
| Restart remote + reconnect                                  | -               | Y                                | Y                 | Y              | Y        | -               | -       | Y           | M                                     | P9                                                        |
| Terminal                                                    | Y (SSH)         | Y                                | Y                 | -              | -        | Y               | -       | -           | Pa (server SSH)                       | out of scope (Polaris Terminal relay exists)              |
| Port forward                                                | -               | Y                                | Y                 | Y              | Y        | Y (tunnels)     | -       | -           | M                                     | later, not in plan                                        |
| Remote printing                                             | Y (PDF)         | Y                                | -                 | -              | -        | -               | -       | -           | M                                     | not planned                                               |
| Virtual display / device as screen                          | -               | Y                                | -                 | Y              | Y        | -               | -       | -           | M                                     | not planned (needs signed drivers)                        |
| Game controllers / relative mouse                           | -               | P                                | -                 | Y              | ?        | -               | Y       | -           | M                                     | P11 (relative mouse); controllers not planned             |
| Pen/touch pressure                                          | -               | Y                                | -                 | Y              | ?        | -               | -       | -           | Pa (touch gestures in viewer)         | P12                                                       |
| Audit log                                                   | Y               | P (paid)                         | Y                 | P              | Y        | Y               | -       | -           | H                                     | P1                                                        |
| 2FA / SSO for viewer                                        | Y               | Y                                | Y                 | Y              | Y        | Y               | -       | P (PAM/NLA) | H (Polaris sign-in)                   | n/a                                                       |
| Rate limits on codes/sign-ins                               | P               | Y (login failure check)          | Y                 | ?              | ?        | ?               | ?       | Y           | H (helper exists)                     | P1                                                        |
| Credential never reaches browser                            | P               | n/a                              | n/a               | n/a            | n/a      | Y               | n/a     | n/a         | Pa (known limit)                      | n/a here (no password: the host is authenticated by keys) |
| Clipboard DLP per entry                                     | -               | P (permission)                   | Y (flags)         | Y (link flags) | ?        | Y               | -       | -           | M                                     | P7                                                        |
| AI agent control (MCP)                                      | -               | -                                | -                 | Y              | -        | -               | -       | -           | Pa (computer_use crate)               | later                                                     |

## 5. Key architecture decision

**The host lives inside Polaris desktop, dials out to the instance, and sends
its own encoded video (encoded by the desktop runtime's built-in hardware
encoders through the WebCodecs API) in end-to-end encrypted frames, over one of
two carriers: a WebSocket relay in the existing sidecar on 443 (always works),
or a peer-to-peer data channel when ICE finds a direct path. Input is injected
by a small signed native helper installed on demand from the existing plugin
pipeline, built from the existing `computer_use` crate.**

Why:

1. **Zero operator setup, both editions, retroactive (Q5).** The sidecar runs in
   both editions and is already routed at `/api/deploy/ws` (priority 100); a new
   path under it needs no edge router, no env var, no port, no DNS. R1s
   needs five ports; the call media server needs forwarded UDP; TURN on 443 would
   need SNI routing on its own hostname (a DNS record). An install updated with
   the Update button gets the feature.
2. **Nothing extra to install (Q1, Q9).** The runtime already captures screens
   (calls), and WebCodecs exposes the OS hardware encoders (Media Foundation,
   VideoToolbox, Linux GPU video acceleration) with software fallback. Phases 2-3 need no native
   code at all; only control (P4) needs the helper, fetched on first use and
   SHA-256-pinned under the signed catalog.
3. **One media pipeline for every carrier.** Encoding ourselves (as R1 and B1
   do) instead of using a WebRTC media track means the same frames, the same
   E2EE layer, the same ABR and the same keyframe logic whether the bytes go
   P2P or through the relay. A media track could not be carried over the
   WebSocket relay, so it would mean two pipelines and two encryption schemes.
4. **E2EE that the server cannot break, PQ-safe (Q8).** The server is the
   rendezvous, so DTLS fingerprints it relays are not enough on their own. The
   app-level handshake uses the existing X-Wing hybrid KEM, authenticated
   attended by a PAKE bound to the one-time code (the existing SPAKE2 code),
   and unattended by device and account keys. Payload is AEAD per frame with
   counters; the relay sees only ciphertext and sizes.
5. **Why not an RDP/VNC server on the target.** Windows Home has no RDP host,
   macOS/Linux need a server enabled, it needs an inbound path, and the
   consent/indicator UX would not be ours. The existing RDP/VNC gateway stays
   for machines without Polaris desktop.
6. **Why not hostd.** Not present in the limited edition (same argument the
   gateway doc makes).
7. **Native engine later, same wire.** When the runtime's pipeline is not
   enough (secure desktop, 4:4:4, 120 fps, zero copy), an optional native
   engine plugin replaces capture+encode behind the same framing (P11).

Costs accepted: relayed video loads the Node sidecar (2-8 Mbit/s per session);
bounded with a per-instance concurrent relayed-session cap, per-session byte
rate, backpressure that drops video before input, and P2P preferred.

## 6. Protocol sketch

- **Signaling and relay path:** `wss://<instance>/api/deploy/ws/support`,
  roles `host` (desktop, account or device key), `viewer` (browser or desktop,
  one-shot ticket in `Sec-WebSocket-Protocol`, as the terminal relay does).
  Frames: `hello`, `offer-code`, `join`, `consent`, `signal` (ICE/SDP, opaque),
  `data` (opaque ciphertext), `bye`. Multi-node: copy the terminal relay's
  route/forward/deliver over `pg_notify`.
- **Channels inside the encrypted session:** `video` (per display, unordered,
  droppable), `cursor` (shape + position, droppable newest-wins), `input`
  (reliable, ordered), `control` (permissions, keyframe request, QoS
  reports, display list, end), `clipboard`, `file` (chunked, reliable), `audio`,
  `chat`. Over the data channel: video/cursor/audio on an unordered channel with
  `maxRetransmits: 0`; the rest reliable. Over the relay: one socket, priority
  queue (input > control > cursor > audio > video), video dropped first.
- **Handshake (attended):** host and viewer each make an ephemeral X-Wing key
  pair; the KEM shared secret and a SPAKE2 secret keyed by the one-time code
  are combined in HKDF with the full transcript (both public keys, code id,
  session id, instance origin). Key confirmation MACs both ways. A server in
  the middle gets one online guess per code; codes die after 3 failed
  confirmations. Then AES-256-GCM (or ChaCha20-Poly1305) per frame, separate
  keys per direction, 64-bit counter nonces, rekey every N GiB or hour.
- **Handshake (unattended):** device enrollment creates a long-term device key
  (Ed25519 + ML-DSA-65 hybrid signature, X-Wing for KEM) registered with the
  instance; the viewer authenticates with its account key (existing X-Wing
  account key in `chat-crypto`). The host signs its ephemeral share; the
  viewer encapsulates to it; the host checks the viewer's account key against
  the grants the instance publishes, signed by the instance. A compromised
  instance can still issue a grant; that is the stated limit (mitigation: the
  device owner's own approval of new viewer keys, optional "ask each time").
- **Code format:** 9 digits shown as `123 456 789` (no ambiguous letters, easy
  to read on the phone) plus an embedded instance hint for cross-instance use:
  a link `https://<instance>/h/<code>` and `polaris://help/<instance>/<code>`.
  Valid 10 minutes, single use, 5 attempts.

## 7. Phased plan (small mergeable PRs)

Each phase is one to three PRs, each shippable with its feature switched off
until the phase that makes it usable. Tests per phase: pure modules with unit
tests (crypto vectors, framing, QoS controller, consent state machine); relay
tests against fake host/viewer sockets like `gateway.test.ts`; flow tests in
the browser for screens. Not exercisable on the dev machine: real capture,
injection, OS prompts, the sidecar in its container; each PR says so.

| Phase | PRs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Delivers                                                 |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| P0    | 1. `@polaris/core` `support-protocol`: frame codec, channel ids, Zod schemas for every control message. 2. `support-crypto`: X-Wing + SPAKE2 handshake, key confirmation, AEAD framing, rekey; golden vectors; reuses `chat-crypto` and `adb-spake2` primitives (move SPAKE2 to core).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Wire format and E2EE, tested, unused.                    |
| P1    | 1. DB (additive): `SupportSession` (who, which device/code, mode, permissions granted, carrier, bytes, outcome, timestamps), `SupportCode` (hash only, expiry, attempts), `SupportDevice` (enrolled device, public keys, owner, org). 2. Capabilities: `remote-desktops.help` (give help by code), `remote-desktops.devices` (enroll own devices), org roles reuse `view`/`connect`, instance switch "Remote support" under the app's settings (default on). 3. Sidecar `support-relay.mjs` (from `terminal-relay.mjs`): roles, tickets, caps (frame size, byte rate per session, relayed sessions per instance, sessions per account), standing check, events to `/api/deploy/remote-desktop` style internal route, audit `remote-desktops.support.*`. Rate limits: code creation per account, redemption per IP and per code.                                                                                                                                                                                                                                                     | Server side complete; nothing visible.                   |
| P2    | 1. Desktop "Get help" entry (tray, menu, deep link, and on the first-run screen before any instance is set, accepting a link that names the instance). Host shows a code; or enters a helper's link. 2. Consent dialog: helper's name, picture, instance, requested mode (view / control), Allow / Deny; nothing captured before Allow. 3. Indicator: always-on-top bar on every display (excluded from capture where the OS allows) with "Viewing" / "Controlling", Pause, Stop; tray badge; ends on Stop, on lock, on sign-out. 4. Capture: runtime capture of the whole screen (primary by default, switchable), WebCodecs encode in a hidden renderer, relay carrier only. View-only.                                                                                                                                                                                                                                                                                                                                                                                           | Attended view-only support works end to end through 443. |
| P3    | 1. Viewer screen in the Remote desktops app: "Help someone" (enter code or create a link), session screen reusing `session-screen.tsx` chrome; decode in a Worker to an OffscreenCanvas; display switcher with thumbnails. 2. Same screen inside Polaris desktop (it is a web page) plus a native window option.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Browser and desktop viewers.                             |
| P4    | 1. Input helper plugin from `computer_use`: scan-code keyboard (layout-independent, plus a "type text" mode), absolute/relative mouse, wheel, touch; listens only on an authenticated local pipe from the desktop main process. Published through `device-plugins` CI, signed. 2. Control request/grant flow: host toggles control on/off at any time; viewer sees why control is unavailable (OS permission missing, helper installing). 3. OS permission walkthroughs (section 8). 4. Special keys: Ctrl+Alt+Del button (works only with the P8 Windows helper; otherwise disabled with the reason), keyboard capture reuse.                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Remote control.                                          |
| P5    | 1. ICE over the support signaling: host and viewer exchange candidates; STUN from the instance's own address list (no third-party STUN by default; the server can answer STUN itself on its existing public UDP port only if one exists, else host candidates + server-reflexive via the call media server when configured). 2. Data-channel carrier with the same encrypted frames; seamless switch relay->P2P and back on failure; the screen shows "Direct" or "Through <instance>". 3. LAN shortcut: when both report the same public address, try host candidates first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | P2P when possible; relay always.                         |
| P6    | 1. QoS controller (pure, tested): RTT from `control` pings, loss/queue depth, decode time reported by viewer; fps 1..60 (120 on capable pairs), bitrate ratio, resolution scale; startup acceleration; anti-oscillation guard; per-viewer, encoder follows the slowest. 2. Capture on change only (skip identical frames; zero cost when still); static refresh: after ~1 s still, send a high-quality frame (lossless 4:4:4 where the codec allows, else a high-QP-free keyframe). 3. Codec negotiation through `VideoEncoder.isConfigSupported` on host and `VideoDecoder.isConfigSupported` on viewer: H.264 (baseline wide support), H.265, AV1, VP9; prefer hardware; low-latency mode, no B-frames. 4. Keyframe on request, per-frame checksum, drop-to-latest on the viewer, cursor channel drawn locally by the viewer. 5. One encode shared by all viewers of a display.                                                                                                                                                                                                   | Speed and quality.                                       |
| P7    | 1. Clipboard text, HTML, images both ways, each direction a permission; files via the file channel. 2. File transfer: drag and drop, chunked with resume and SHA-256, size cap, save location prompt on the host, audit per file. 3. Chat inside the session (and transcript saved to the session log if both agree). 4. Audio: system audio capture where the runtime offers it (Windows loopback; macOS and Linux shown as unavailable unless the native engine is present), Opus via `AudioEncoder`; viewer microphone to host only with the native engine (needs a virtual device). 5. Permission flags per session and per link (view-only, no files, no clipboard, time box, ask each time).                                                                                                                                                                                                                                                                                                                                                                                  | Daily-use affordances.                                   |
| P8    | 1. Enroll this device (Polaris desktop, signed in): becomes a computer of kind "Polaris desktop" in My computers, shareable with the same `AccessGrant` and org roles. 2. Background host: idle cost is one presence socket (reuse the notifications stream the desktop already holds if possible, else one relay socket); capture starts on connect. 3. Unattended policy per device: "ask each time" / "allow my account" / "allow granted people", notify on connect, indicator always on. 4. Windows helper service (optional, one UAC prompt, from the plugin catalog): SYSTEM process that follows the active console session and the input desktop, so lock screen, UAC prompts, elevated windows and sign-in after restart work; Ctrl+Alt+Del via the system API. Attended sessions offer a one-off "allow admin prompts" elevation instead. 5. macOS: login-window access needs a privileged launch daemon; offered as optional, otherwise sessions start after the user signs in. 6. Linux: portal restore token kept so later sessions do not re-ask; X11 needs nothing. | Own and org devices.                                     |
| P9    | 1. Privacy mode: Windows black overlay excluded from capture (display affinity) + block local input through the helper; macOS and Linux disabled with the reason. 2. Lock after session end (option). 3. Restart the computer and reconnect (unattended only). 4. Wake-on-LAN: send the magic packet from another enrolled device on the same LAN (the M1 model), MAC learned at enrollment; shown only when such a device is online.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Remote-office extras.                                    |
| P10   | 1. Session recording, opt-in per org/device, shown in the indicator: viewer-side mux of the decrypted encoded chunks into WebM/MP4 without re-encode, stored in Drive under the org, retention setting; the helped person is told before Allow. 2. Second viewer (view-only join, control hand-off), admin shadow for org devices with notification. 3. All displays side by side. 4. Annotation reusing the call annotate overlay (`clients/desktop/src/main/annotate-overlay.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Team and compliance.                                     |
| P11   | Optional native engine plugin (Rust, on demand): DXGI duplication -> GPU NV12 -> Media Foundation / GPU vendor encoders (zero copy); ScreenCaptureKit -> VideoToolbox; portal/portal screen stream (GPU buffers) -> Linux GPU video acceleration; 4:4:4/4:2:2 text mode, 120 fps, HDR later; system audio on macOS/Linux; relative mouse lock. Same frames and crypto; the host switches to it when installed and falls back to the runtime pipeline.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Peak performance.                                        |
| P12   | Mobile/TV viewer polish (touch, pen, on-screen keys; reuses phone keyboard and gestures from the RDP screen); Android as a host is out of scope (needs screen projection consent and an accessibility service; separate decision).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Phones and TV as viewers.                                |

Out of the plan, with reason: remote printing (needs a virtual printer driver),
virtual display / device as extra screen (needs signed display drivers),
game controllers (needs a virtual controller driver), port forwarding (Polaris
already has tunnels and the VPN app), terminal (Polaris Terminal relay exists).

## 8. OS permission realities and how each is handled

| OS            | Reality                                                                                                                                                                                                                                                                                      | How the studied projects handle it                                                                                                                                                                        | Polaris plan                                                                                                                                                                                                                                                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS         | Screen Recording permission (TCC) per signed app; newer macOS re-confirms periodically for apps not using the system picker; app relaunch after grant. Accessibility permission to post input events. Microphone for voice. Login window and FileVault pre-boot not reachable by a user app. | R1: checks with the preflight APIs and opens the panes; B1: setup checks each permission one by one; M1 agent runs as a daemon for the login window.                                                      | Pre-flight in the "Get help"/enroll screen: one row per permission with "Open settings" and a live state; relaunch prompt after grant. The app is already signed/notarized (`mac-signature.ts`, `entitlements.plist`); the input helper must be signed by the same team so TCC grants attach to a stable identity. Login-window access only with the optional daemon. |
| Windows       | Normal user process cannot see or click the secure desktop (UAC, lock screen, Ctrl+Alt+Del), or send input to elevated windows (UIPI). `SendSAS` needs a SYSTEM service or a policy.                                                                                                         | R1, B1, M1: SYSTEM service that launches a capture/input process into the active session and switches to the input desktop; R1 portable mode elevates once per session; M1 assistant documents the limit. | Without the helper: UAC prompts show as a paused frame and the viewer is told "The person must click Yes on their screen" with a button to ask them for admin prompts (one-off elevation). With the optional helper service (P8): full access. Keyboard capture reuses `keyboard-hook.ts`.                                                                            |
| Linux Wayland | No global capture or injection; desktop portal ScreenCast + RemoteDesktop with a user prompt; restore token to skip later prompts (persist mode); newer portals offer EIS for input; uinput needs root; login screen unreachable.                                                            | R1: portal + restore token, uinput fallback as root; B1: portal screen stream + uinput; Q1: one route per compositor family.                                                                              | Runtime capture already uses the portal (calls). Input helper uses the RemoteDesktop portal (`computer_use` Wayland session) with restore token stored per device; uinput not used (needs root). Compositor without the RemoteDesktop portal: view-only with the reason.                                                                                              |
| Linux X11     | XShm/XTEST work without prompts.                                                                                                                                                                                                                                                             | All.                                                                                                                                                                                                      | Works directly.                                                                                                                                                                                                                                                                                                                                                       |

## 9. Security checklist carried by every phase

- Server never sees plaintext frames; relay frames are opaque and size-capped.
- Codes stored hashed, single use, short TTL, attempt-limited; creation and
  redemption rate-limited per account and IP; PAKE gives a MITM one guess.
- Consent cannot be bypassed in attended mode: the host's capture starts only
  after the local Allow; the indicator cannot be hidden by the viewer; Stop is
  local and immediate.
- Unattended only on devices enrolled by their signed-in owner (or an org admin
  with the owner's consent screen), visible in the device's own settings with
  "Turn off remote access" that works offline.
- Input helper accepts commands only from the desktop main process over an
  authenticated local pipe; ships signed, SHA-256-pinned, installed on demand.
- Every session, permission change, file transfer and recording is audited
  (`audit-service.ts`) and in the Remote desktops connection log.
- Banned/ended accounts lose live sessions through the existing standing check.
- Errors shown to people are sentences with the fixing button; internals logged
  server-side only.

## 10. Open questions for the owner (do not block P0-P3)

1. Cross-instance help: may a desktop signed into instance A (or none) accept
   help from a helper on instance B? Plan assumes yes, through the link that
   names B, with B's identity shown in the consent dialog.
2. Default for recording: off, opt-in per org. Confirm.
3. Whether the optional Windows helper service and macOS daemon may be offered
   at all (they run privileged).

## 11. Implementation notes (P0, P1)

What was decided while building, where it refines the sketch above.

- **Code split.** The nine digits are four rendezvous digits, handed out by the
  instance (unique among live codes) and stored only as a keyed hash, and five
  secret digits, drawn on the device that shows the code and never sent to the
  instance. The secret digits are the SPAKE2 password, so an instance in the
  middle gets one online guess per handshake; the host counts every hello it
  answered that was never confirmed (`SupportCodeGuard`, three) rather than
  trusting the instance to report them. Either end may show the code: the helper (a link or
  digits read to the helped person) or the helped computer.
- **Handshake.** One X-Wing encapsulation (the host encapsulates to the
  viewer's ephemeral key) plus SPAKE2 over Ed25519 with the code's secret
  digits, combined in HKDF-SHA256 salted with a hash of the whole transcript
  (session, rendezvous, instance origin, every public value), then an HMAC key
  confirmation from each side. One encapsulation is enough: both key pairs are
  ephemeral, and the PAKE authenticates the exchange.
- **Frames.** 16-byte header (version, channel, flags, reserved, epoch,
  counter) that is the AEAD's additional data; AES-256-GCM per direction and
  epoch, nonce = epoch || counter, rekey every 2^24 frames, 1 GiB or hour, a
  64-frame replay window. The channel is readable by the relay on purpose, so
  it can drop video before input on a slow link.
- **Where it lives.** Wire format and schemas: `@polaris/core/support-protocol`.
  Handshake and frames: `@polaris/chat-crypto/support-session`, with a
  browser-safe port of the desktop's SPAKE2 (`@polaris/chat-crypto/spake2`)
  held to the desktop's own known answers. Relay: `support-relay.mjs` in the
  sidecar at `/api/deploy/ws/support`; its questions go to
  `POST /api/deploy/remote-support` (admit, paired, consent, alive, ended,
  standing). Codes, tickets and the switch: the Remote desktops app
  (`src/lib/support.ts`, `src/actions/support.ts`), through host API 1.21.
- **Permissions.** `remote-desktops.help` and `remote-desktops.devices`, both
  granted by `remote-desktops.use` and `remote-desktops.manage`, so every role
  that already had the app reaches them after an update with nothing edited.
  Asking for help needs `use`; giving it needs `help`. An administrator viewing
  as somebody else can do neither. The instance switch is a setting that is on
  when missing; turning it off ends every live session and code.
- **Bounds.** Code lifetime 10 minutes, 5 redemptions per code, 10 codes per
  account per hour, 20 redemptions per account and 30 per address per 10
  minutes, 3 open sessions per account, tickets of one minute spent on first
  use on any node. Relay: 256 KiB frames, 1000 frames/s per socket, 2 MiB/s per
  direction of a session (8 MiB burst), video dropped above 1 MiB unsent and the
  reader cut off above 8 MiB, 32 sessions per node, 3 per account, hello within
  10 s, the second end within 10 minutes, an end that dropped within 30 s, 2
  minutes of silence ends a session. Nothing but handshake frames crosses
  before the host's Allow, and a reconnecting end has to be allowed again.
- **Control of a screen shared in a call.** A different entry point than the
  phased plan above: a viewer of a call's screen share can ask the sharer to
  control it, instead of a code read aloud or typed. The sharer is warned
  (whoever takes control can do anything they can, including reading
  passwords and installing software) and allows or declines in the call;
  allowing opens an ordinary remote-support session for them to host
  (`createSupportCode` with `origin: "call"`, audited the same way as a
  code), and its nine digits travel end-to-end encrypted inside the call
  (ECDH P-256 + HKDF + AES-GCM between two one-off key pairs, bound to the
  call, both seats and the request - `dashboard/apps/web/src/lib/chat/call-control.ts`),
  never shown to either person. Input (`dashboard/packages/core/src/support-protocol.ts`'s
  `input` channel) is typed by a Windows `SendInput` helper
  (`clients/desktop/src/main/remote-control.ts`) by scan code, onto the
  shared screen only; an always-on-top indicator with a Stop button and
  Ctrl+Alt+End covers every phase-P2 requirement for this path, but only on
  Windows and only while a call is the way in - the app's own "Get help"
  code-entry screen, macOS/Linux hosting, and P3's standalone viewer screen
  are still not built.
- **Known limit.** Both ends must reach the same node: the stream is too heavy
  for the cross-node path the terminal relay uses. Anonymous or cross-instance
  hosts (open question 1) are not built: in P1 both ends are signed in to the
  same instance.

## 12. Implementation notes (P2)

Built in Polaris desktop (`clients/desktop/src/main/support`,
`src/renderer/support*`), with one server route the desktop asks with its
window's sign-in: `POST /api/apps/remote-desktops/support` (code, redeem,
helper, end). A Polaris without it answers 404, which the app says in words.

- **View only.** The prompt shows the view/control choice with control
  disabled; consent is always sent with mode `view`. The `input` channel is
  read and dropped; P4 plugs in at `HostWire` (`renderer/support-wire.ts`).
- **Signed in only.** Get help is in the tray, the menu (macOS) and
  `polaris://help/<instance>/<code>` links, for the Polaris in use. The
  first-run entry and links to another Polaris are not built (anonymous and
  cross-instance hosts do not exist server side); such a link is named, not
  followed. A link only fills the box: connecting takes a press.
- **The prompt** appears only after the other end proved it holds the code,
  names the helper as the server knows them (not as the peer says), and counts
  60 seconds of silence as Deny.
- **Ends** on Stop, lock, sleep, sign-out, another Polaris, quit, the peer
  leaving, a lost socket, or an indicator that cannot be shown or goes away. A
  lost socket is not rejoined; the person asks again with a new code.
- **Indicator.** One bar per display, not closable, excluded from capture
  where the system allows (not Linux, not Windows before build 19041). The
  tray offers "Stop remote help" and says so in its tooltip; no icon badge.
  Wayland may ignore the bar's position and always-on-top.
- **Capture.** A hidden window on its own session, handed a screen only after
  Allow. H.264 (annex B), VP8 where there is no H.264 encoder; 15 fps,
  2.5 Mbit/s, at most 1920x1200, a keyframe every 4 seconds and after any
  skipped frame. A still screen sends its last picture again when one is owed.
- **Wire additions** (`@polaris/core/support-protocol`), for P3: control
  messages `video-format` and `paused`; a `video` message is version(1) ||
  keyframe(1) || timestamp(8, microseconds) || chunk, sent in FIRST..LAST
  fragments. The viewer switches display with `display` and should ask for a
  `keyframe` when it loses one.
- **Origin binding.** The host binds the address the desktop app was set up
  with. A viewer reaching the same Polaris under another address fails the
  confirmation; section 13's Binding note settles this for P3 with a value
  the instance derives from its own secret, used here too.

## 13. Implementation notes (P3, P4, invites and guests)

- **Helper's screen.** `/remote-desktops/help`: create a code and an invite link,
  or type the code a helped computer shows. The viewer decodes with WebCodecs on
  a canvas and switches displays.
- **Invite link.** `https://<instance>/h?i=<invite>#<nine digits>`, not
  `/h/<code>`: the path would have put the secret half in the server's logs.
  `<invite>` is the session id with a keyed tag, so only the link's holder learns
  who is asking.
- **Guests.** No account is needed to be helped. A guest can only take the helped
  end of a code a helper showed, once; their id carries UUID version 8 and their
  key opens that session alone. Tried too often, per address or across the
  instance, redemption is refused. The desktop app sends the link's `<invite>`
  too, and a valid one skips the instance-wide limit, so junk tries cannot keep
  out somebody who was sent a link. An account without Remote desktops is helped
  as a guest as well.
- **https only for guests.** The app reaches a Polaris it is not set up with over
  https alone, so over plain http the link's page says so instead of offering
  to open the app, and Help someone says it before a code is made.
- **Binding.** Both ends bind a value the instance derives from its own secret,
  not the address each one uses. An older desktop app is told to update.
- **Control.** Windows only, through the same `SendInput` helper call control
  uses, chosen by the helped person in the prompt (view is the default).
  Ctrl+Alt+End ends the session. Elevated windows and the secure desktop stay out
  of reach (P8). macOS and Linux are view only: no input helper ships for them.

## 14. Implementation notes (P8, unattended access)

- **Approval.** Polaris desktop (Get help, Allow unattended access) asks to be
  approved and shows an eight-character code, valid ten minutes. Its owner
  enters it in Remote desktops, Unattended access, with a fresh proof of
  identity. The computer is then known by a random token the instance keeps
  only a keyed hash of; it opens no port and asks every five seconds.
- **End to end.** Instead of the device signing keys sketched in section 6, the
  computer draws a twelve-character access key and shows it locally. Whoever
  connects types it, and it is the PAKE password of the same handshake attended
  help uses, so the instance cannot read or steer a session, nor start one that
  the computer accepts. Ten connections without the key in an hour and the
  computer refuses more for the rest of it.
- **Policy, on the server.** Owner plus up to twenty named accounts, days and
  hours in the owner's time zone, longest session, and a proof of identity
  spent by each connection (`remote-unattended` step-up). `SupportSession.endsAt`
  closes a session at the relay's next check.
- **On the computer.** The indicator is up for the whole session and Stop ends
  it. "Turn off remote access" works offline. Allowing it turns on start at
  login.
- **Not built.** Windows alone can be controlled; macOS and X11 are view only,
  Wayland is refused. A locked screen, the sign-in screen, UAC prompts and a
  sleeping computer are out of reach (needs the privileged Windows helper).
  No "ask each time" policy, sharing through `AccessGrant` or organization
  roles, notification on connect, Wake-on-LAN, clipboard, files, audio,
  terminal or process list.


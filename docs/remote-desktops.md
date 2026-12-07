# Remote desktops

An optional app (`dashboard/apps/remote-desktops`, id `remote-desktops`,
es-ES "Escritorios remotos") for people who are not technical: a list of the
computers they may use, and one click opens one in the browser, over the whole
window. Administrators add the computers once and share each one.

## Why it is an app

Checked against `docs/app-boundaries.md`:

1. **Own primary object**: a remote computer (address, protocol, sealed
   sign-in). No other app stores one. Servers holds Polaris's own hosts, not
   office PCs.
2. **Own daily screen**: My computers, opened on purpose every morning.
3. **Own access decision**: "may use the reception PC" is granted to sales and
   office staff who hold nothing in Servers or Deploy.
4. **Real weight**: CRUD, per-computer sharing, sessions with their own
   lifecycle, a connection log.

## What phase 1 ships

| Area | What |
| --- | --- |
| Computers | Add, edit, remove (`remote-desktops.manage`). RDP, VNC, or SSH (opens a Polaris server's terminal). |
| Import | Windows Remote Desktop files (`.rdp`, UTF-16LE or UTF-8): address, port, user name and domain become an RDP computer (`model/rdp-file.ts`). The file's saved password (`password 51`, DPAPI, opens only for the Windows account that saved it) is never read; the person types it when connecting. RD Gateway, RemoteApp, a start program and drive or device redirection are named as not imported. Already-added computers (same address, port and user) are skipped on both sides. |
| Sign-in | Shared: a user name and password an administrator saves on the computer, used by everyone who opens it. Personal: with no shared sign-in, each person types their own and may tick "Remember for this computer" (`RemoteSavedLogin`, one per person and computer, saved only after the computer accepted it; nobody else can read or use it). The shared one wins when both exist, the split Devolutions Remote Desktop Manager (entry credentials vs My personal credentials) and Guacamole (connection parameters vs per-user tokens) use. Both sealed with the master key (`@polaris/storage` `encryptSecret`, the same as every other credential). The end screen shows "Saved login: user" with Change and Forget; the password is never shown. Saving, forgetting and each session that used one are in the connection log. Removing the computer or the account deletes them; a share taken back deletes that person's the next time they open the app or the computer. |
| Sharing | Polaris's one share dialog: an `AccessGrant` on `remote-desktops.computer` (capability `connect`) to a person, team or role, with its date range, weekly window and use count. |
| Permissions | `remote-desktops.use` (rail entry, sees shared computers), `remote-desktops.manage` (implies use; every computer, sharing, the log). Granted through roles and Users > Capabilities. |
| Session | Full window, resolution follows the window (RDP display control channel, noVNC `resizeSession`), full screen, Ctrl+Alt+Del, Disconnect, clipboard both ways (IronRDP auto clipboard; noVNC clipboard events and paste on focus). |
| Errors | Off or unreachable, sign-in refused (saved or typed), remote desktop switched off on the computer, connection lost, ticket expired. No internals on screen. |
| Log | Every connection: who, which computer, when requested, connected, ended, outcome, bytes. Kept after the computer is removed (by name). Also written to the instance audit log (`remote-desktops.connect`, `remote-desktops.computer.*`). |

## Architecture

```
browser (IronRDP WASM | noVNC)
   |  wss://<dashboard>/api/deploy/ws/desktop/{rdp,vnc}   (existing edge router, priority 100)
   v
WebSocket sidecar (apps/web/ws-server.mjs) -> desktop-gateway.mjs
   |  TCP (RDP: X.224 + TLS done here; VNC: bytes)
   v
computer (office LAN, through the VPN app's site gateway, or any address this Polaris reaches)
```

### The gateway is never an open proxy

- The browser asks the app to connect (`connectAction`). The server checks the
  permission and the grant, writes the session row and signs a ticket:
  `{v, sid, uid, cid, proto, host, port, exp}`, HMAC-SHA256 with a key derived
  from `POLARIS_AUTH_SECRET` (`remote-desktops-host.ts`). Valid 60 s; the
  gateway refuses anything claiming longer than 120 s.
- The gateway connects only to the ticket's `host:port`. The destination the
  RDP client writes into its own RDCleanPath request is ignored.
- A ticket is spent on first use (per session id, in memory until it expires).
- The resolved address must not be loopback, unspecified, link-local
  (169.254/16, cloud metadata) or multicast; checked at save time and again
  after DNS resolution in the gateway. Private ranges are allowed: they are
  the point.
- Sessions count as the sidecar's live terminals, so an account that is banned
  or ended loses them with the existing standing check (VULN-0038 path).
- Events (`connected`, `ended`, `unreachable`, `failed`) go back to the web app
  over the loopback internal route `/api/deploy/remote-desktop`, gated by the
  same internal key as the terminal's `redeem`.

### Where the gateway runs, and why not hostd

The brief preferred `crates/polaris-hostd` or a small Rust crate. Phase 1
puts it in the WebSocket sidecar instead, because:

- The sidecar runs in **both** editions; hostd does not exist in the limited
  edition, so a hostd gateway would be a feature switched off there.
- The browser already reaches the sidecar through the existing
  `/api/deploy/ws` router (priority 100). hostd is never exposed to the
  browser; a new route to it means a new Traefik router and a new auth path.
- No new environment variable, port or container: an existing install gets it
  from the Update button alone (CLAUDE.md, "How a deployment actually gets
  your change").

The protocol work that is heavy and security-relevant on the client side -
the RDP stack, CredSSP/NLA, codecs - is Rust (IronRDP compiled to WASM). The
gateway itself is ~400 lines of Node (DER for RDCleanPath, a TLS client, a
relay). Moving it into a Rust crate behind the sidecar is a later option once
the dashboard image builds Rust binaries for the sidecar; nothing in the
browser or the ticket format would change.

### RDP: RDCleanPath

IronRDP's web client speaks RDCleanPath (the protocol Devolutions Gateway
implements): the client sends one DER `RDCleanPathPdu` (version 3390) with its
X.224 Connection Request and the proxy auth token; the gateway opens TCP,
forwards the X.224 request, reads the TPKT-framed confirm, performs the TLS
handshake with the computer, and answers with the X.224 confirm, the
computer's certificate chain and the resolved `server_addr`. From then on the
WebSocket carries the TLS session's plaintext; the client runs CredSSP against
the public key in that chain. Errors are RDCleanPath error PDUs: HTTP 403 for
a bad ticket, the WSA code for a failed dial (10061 refused, 10060 timeout...),
a TLS alert for a failed handshake; the screen maps them to its sentences.

### VNC

noVNC connects to `/api/deploy/ws/desktop/vnc` offering the ticket as the
WebSocket subprotocol; the gateway relays bytes (what websockify does).

### Clients

The screens are plain web pages, so the browser, the desktop app and the
Android/TV webviews all get them. The RDP backend (~5.8 MB, WASM inlined) is
loaded only when a session opens.

## Dependencies (checked licenses)

| Package | Version | License | Use |
| --- | --- | --- | --- |
| `@devolutions/iron-remote-desktop` | 0.12.0 | MIT OR Apache-2.0 | web component (canvas, input, clipboard) |
| `@devolutions/iron-remote-desktop-rdp` | 0.8.0 | MIT OR Apache-2.0 | IronRDP compiled to WASM, prebuilt by Devolutions |
| `@novnc/novnc` | 1.7.0 | MPL-2.0 (unmodified, used as a library) | VNC client |

Pinned exactly in `apps/remote-desktops/package.json` and the lockfile. The
IronRDP WASM is consumed prebuilt from npm, so CI does not need a Rust/wasm-pack
toolchain for it.

## Known limits (phase 1)

- **Saved sign-in reaches the browser.** IronRDP's client does NLA itself, so
  the saved password is sent to the person's browser for the session it starts
  (over the authenticated action, never stored on the page). A determined user
  with developer tools could read it. Credential injection at the gateway
  (Devolutions Gateway's approach) is the fix and a later phase. Until then,
  computers whose password must stay secret should use "each person signs in".
  A personal saved login is delivered the same way, to its own owner only.
- **SSH** opens the linked Polaris server's page and terminal, under the Servers
  permission; it is not granted by sharing the computer.
- **Not exercised here**: no Docker on the development machine, so the sidecar
  inside the dashboard container, the edge route under a real hostname, and a
  real Windows/VNC computer were not exercised. The gateway's RDCleanPath
  handshake, TLS and relays are exercised in tests against local fake
  computers (`apps/web/test/remote-desktops/gateway.test.ts`); the IronRDP
  WASM client itself was not run end to end against the gateway.
- Audio, drive redirection, printing, multi-monitor and file transfer are
  supported by IronRDP but not wired in phase 1.

## Reaching office machines

Phase 1 (this): any address reachable from the Polaris server, including an
office subnet through the VPN app in split-tunnel mode with an enrolled office
gateway, so only that subnet goes through the tunnel and the person's own
traffic and IP are untouched.

Later phases (not built):

1. **Agent per PC**: a small Polaris agent on each computer dials out to
   Polaris, so no inbound route or VPN is needed (the NetBird / RustDesk model).
2. **Mesh connector**: reach computers already on a third-party mesh network
   through a connector node, configured in Admin. Never named in the UI.

## Parity list (Apache Guacamole as the reference)

| Guacamole feature | Phase 1 |
| --- | --- |
| RDP, VNC, SSH | yes (SSH via the server terminal) |
| Connections shared with users and groups | yes (share dialog, with time windows and use counts) |
| Saved or prompted credentials | yes |
| Clipboard | yes |
| Dynamic resolution | yes |
| Full screen, Ctrl+Alt+Del | yes |
| Connection history | yes |
| Session recording | no |
| File transfer, drive, printing, audio | no (later) |
| Connection sharing (watch someone's session) | no |
| Wake-on-LAN | no |

## Prior art

- IronRDP and its web client: https://github.com/Devolutions/IronRDP
  (`web-client/`, `crates/ironrdp-web`)
- RDCleanPath: https://github.com/Devolutions/IronRDP/tree/master/crates/ironrdp-rdcleanpath
- Devolutions Gateway (RDCleanPath server side, credential injection):
  https://github.com/Devolutions/devolutions-gateway
- NetBird browser client (IronRDP in WASM with RDCleanPath reimplemented over
  its own transport, temporary per-session policy):
  https://docs.netbird.io/manage/peers/browser-client/architecture
- Cloudflare's browser-based RDP, also on IronRDP:
  https://blog.cloudflare.com/browser-based-rdp/
- noVNC: https://github.com/novnc/noVNC
- Apache Guacamole user guide: https://guacamole.apache.org/doc/gug/

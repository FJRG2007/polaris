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

| Area        | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Computers   | Add, edit, remove (`remote-desktops.manage`). RDP, VNC, or SSH (opens a Polaris server's terminal).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Import      | Windows Remote Desktop files (`.rdp`, UTF-16LE or UTF-8): address, port, user name and domain become an RDP computer (`model/rdp-file.ts`). The file's saved password (`password 51`, DPAPI, opens only for the Windows account that saved it) is never read; the person types it when connecting. RD Gateway, RemoteApp, a start program and drive or device redirection are named as not imported. Already-added computers (same address, port and user) are skipped on both sides.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Sign-in     | Shared: a user name and password an administrator saves on the computer, used by everyone who opens it. Personal: with no shared sign-in, each person types their own and may tick "Remember for this computer" (`RemoteSavedLogin`, one per person and computer, saved only after the computer accepted it; nobody else can read or use it). The shared one wins when both exist, the split Devolutions Remote Desktop Manager (entry credentials vs My personal credentials) and Guacamole (connection parameters vs per-user tokens) use. Both sealed with the master key (`@polaris/storage` `encryptSecret`, the same as every other credential). The end screen shows "Saved login: user" with Change and Forget; the password is never shown. Saving, forgetting and each session that used one are in the connection log. Removing the computer or the account deletes them; a share taken back deletes that person's the next time they open the app or the computer. |
| Sharing     | Polaris's one share dialog: an `AccessGrant` on `remote-desktops.computer` (capability `connect`) to a person, team or role, with its date range, weekly window and use count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Permissions | `remote-desktops.use` (rail entry, sees shared computers), `remote-desktops.manage` (implies use; every computer, sharing, the log). Granted through roles and Users > Capabilities. An organization's own role adds `remote-desktops.view` (sees every computer of the organization) and `remote-desktops.connect` (opens them; implies view); `remote-desktops.manage` in the role covers both.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Session     | Full window, resolution follows the window (RDP display control channel, noVNC `resizeSession`), full screen, Ctrl+Alt+Del, Disconnect, clipboard both ways (IronRDP auto clipboard; noVNC clipboard events and paste on focus). Polar's toggle and the search's own keys (as rebound) stay Polaris's inside the session - caught before either client, played back on the page, letting go of the session's focus and full screen; every other key, including the remote computer's own shortcuts, reaches it as before (`screens/polaris-keys.ts`). A press on the remote screen or its bar still closes an open Polaris menu, although the screen stops every press it takes from reaching the page (`screens/outside-press.ts`, BUG-0395). |
| Errors      | Off or unreachable; reached but the port refused (remote desktop switched off on the computer); the saved address not found; sign-in refused (saved or typed); security layer off; stalled; connection lost; ticket expired. The client's own message, with the network, status or TLS code it carried, is shown under the sentence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Log         | Every connection: who, which computer, when requested, connected, ended, outcome, bytes. Kept after the computer is removed (by name). Also written to the instance audit log (`remote-desktops.connect`, `remote-desktops.computer.*`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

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
- Events (`connected`, `alive` once a minute, `ended`, `unreachable` and
  `failed` with a reason) go back to the web app over the loopback internal
  route `/api/deploy/remote-desktop`, gated by the same internal key as the
  terminal's `redeem`. A failure is reported before the socket closes, so the
  screen reads the reason back (BUG-0323).
- The log never keeps a row open: one still Started three minutes after its
  ticket was minted ends as Failed (`abandoned`), and a Connected one the
  gateway stopped reporting ends as Ended (`lost`) at the time it was last seen.
  Both are settled before the log is read.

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
a bad ticket, the WSA code for a failed dial (10061 when something answered
and refused the port - read as remote desktop switched off, not the PC being
off; 11001 when the address does not resolve; 10060 and the rest read as
unreachable), a TLS alert for a failed handshake; the screen maps them to its
sentences and shows the codes themselves beside it (`rdpDetail` in
`screens/engines.ts`).
A handshake that fails with no alert to report still carries a status, so it
never reads as the computer being off: 501 when the computer's X.224 confirm
rules TLS out (a negotiation failure, or standard RDP security chosen - its
security layer is set to RDP, which IronRDP does not speak; the gateway stops
there instead of sending a TLS hello it would ignore), 504 when it connected
and then stopped answering or answered with something that is not RDP.

The TLS leg uses the library's defaults first. When the computer turns that
down (alert 40/70/71, no shared cipher, or a hang-up mid-handshake) the
gateway dials again once with a permissive profile (TLS 1.0 and up, cipher
security level 0, classic key-exchange groups only), the way FreeRDP's
`/tls-seclevel:0` does, because an old Windows RDP server can speak nothing
newer. The alert in the error PDU is the one the library reported, never a
default; a timeout carries none. The retry is in both gateways, so the desktop
app's own needs a desktop release to carry it.

### VNC

noVNC connects to `/api/deploy/ws/desktop/vnc` offering the ticket as the
WebSocket subprotocol; the gateway relays bytes (what websockify does).

### Clients

The screens are plain web pages, so the browser, the desktop app and the
Android/TV webviews all get them. The RDP backend (~5.8 MB, WASM inlined) is
loaded only when a session opens.

## Dependencies (checked licenses)

| Package                                | Version | License                                 | Use                                               |
| -------------------------------------- | ------- | --------------------------------------- | ------------------------------------------------- |
| `@devolutions/iron-remote-desktop`     | 0.12.0  | MIT OR Apache-2.0                       | web component (canvas, input, clipboard)          |
| `@devolutions/iron-remote-desktop-rdp` | 0.8.0   | MIT OR Apache-2.0                       | IronRDP compiled to WASM, prebuilt by Devolutions |
| `@novnc/novnc`                         | 1.7.0   | MPL-2.0 (unmodified, used as a library) | VNC client                                        |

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

Every connection is made by the Polaris server (the gateway in its WebSocket
sidecar), so a computer has to be reachable from there: directly, or through a
**network path**.

### Network paths

A computer connects Direct or through one path. A path belongs to one person
(`personal`), an organization (`organization`, its members travel it) or the
instance (`instance`, everyone), stored in `RemoteNetworkPath`.

| Who          | May add, edit, remove                             | May travel  |
| ------------ | ------------------------------------------------- | ----------- |
| Personal     | its owner                                         | its owner   |
| Organization | members with the organization's `settings.manage` | its members |
| Instance     | instance administrators                           | everyone    |

`canManagePath` / `canUsePath` (`apps/remote-desktops/src/model/networks.ts`)
are the one rule: the server enforces them and the screens draw Edit, Remove
and the scope choice from them. A computer's own path (`RemoteComputer.pathId`,
chosen by `remote-desktops.manage`) can only be an organization's or the
instance's; a person may set their own way to a computer they may open
(`RemoteComputerRoute`), which wins over the computer's for them only. A session
through an organization's path by somebody not on it is refused in words.

| Kind                                 | State                                                                                                                                          | Why                                                                                                                                                                         |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSH jump host                        | works, every edition                                                                                                                           | the gateway opens a `direct-tcpip` channel (`ssh -J`) with `openTunnel` (`@polaris/ssh`); the jump host's key is pinned when the path is saved and an empty pin set refuses |
| Tailscale / Headscale                | works in the full edition, beside a daemon that reports `sealedNetworks`; off with a sentence in the limited edition or beside an older daemon | a connector per path (see below), dialed over SOCKS5                                                                                                                        |
| WireGuard config                     | off                                                                                                                                            | the tailnet connector does not speak plain WireGuard; a userspace WireGuard connector would need its own image                                                              |
| Polaris VPN network                  | off                                                                                                                                            | the VPN's gateways are on other servers; this server is not a peer                                                                                                          |
| Agent on the PC (reverse connection) | not built                                                                                                                                      | needs a client on each computer                                                                                                                                             |

A path's sign-in (password, or key and passphrase) is sealed with the master key
(`sealPathSecret`, the same sealing as a computer's password) and never returned
to a browser: the ticket names only the path id, and the gateway asks
`/api/deploy/remote-desktop/via` for the sign-in by session id, answered only
for a session recorded with that path, still starting and minutes old.

### The tailnet connector

A Tailscale or Headscale path runs one container per path
(`apps/web/src/lib/remote-desktops-tailnet.ts`), started through hostd with the
ordinary compose deploy, so hostd needed no new endpoint. It is the official
`tailscale/tailscale` image in userspace networking (`TS_USERSPACE=true`: no
`/dev/net/tun`, no capability) with tailscaled's SOCKS5 proxy on port 1055
(`TS_SOCKS5_SERVER`), `--accept-routes` so subnet routers on the tailnet work,
`--login-server` for Headscale, `TS_AUTH_ONCE` and a state volume so a restart
keeps the node.

The SOCKS5 proxy has no sign-in, so the container is on two private networks
and nothing else - the layout a restricted Code session uses for its egress
proxy:

- a sealed one (`polaris-net-i...`), created `--internal`, which hostd attaches
  the dashboard to, and the desktop gateway too when the network carries a
  connector (`sealed_joiners`): whichever one makes the session's dial - the
  gateway inside the web container, or the full edition's own `desktop-gateway`
  container when it is healthy - reaches the proxy there by the service's name;
- a names one (`polaris-net-p...`), which hostd never attaches Polaris's own
  containers to: the connector's only way out, to the coordination server and
  the relays.

No other container on the machine can reach the tailnet; it is never on the
shared network apps join. Signing in is an auth key saved with the path (sealed
like any other path secret, handed only to the container) or the login link
from `tailscale status --json`, shown on the path's row to whoever manages it.
Saving starts the connector; moving it to another control server signs it out
and drops the saved key; removing the path runs `tailscale logout` and takes the
container down (its state volume stays, listed under Volumes, with no sign-in in
it). A session or a check through a connector in a state that plainly means
down (off, stopped, needs-login, needs-approval, limited, update) is answered
`connectorDown` before anything is dialed; a status that only reads as still
starting is read again before that conclusion is drawn, since the same reading
is also what a status cut at the host daemon's 16 KiB output cap looks like on
a tailnet with many machines (`connectorStatus` asks without the peer list to
stay under that cap in the first place).

An update recreates the dashboard and the gateway's containers, which puts both
off every connector's sealed network until the next network reconcile.
`registerNode` (`apps/web/src/instrumentation-node.ts`) calls
`rejoinTailnetConnectors` (`apps/web/src/lib/remote-desktops-host.ts`) a minute
after boot and again five minutes after, for one that came up slow: every
connector that is not off or stopped is started again with `startConnector`'s
`pull` set to `"missing"`, so a connector already running keeps its container
(and its tailnet identity) instead of being recreated - starting it is only how
hostd is asked to attach the gateway to its sealed network again.

An auth key, like the Admin > Domains Tailscale component's, reaches the
container as `TS_AUTHKEY`, so it is in the compose file hostd writes under its
deploy root, readable by root on the host, and stays there after the path is
removed (hostd removes only application compose directories). `TS_AUTH_ONCE`
means it is spent once; a one-off or expiring key, or the login link, leaves
nothing reusable behind. The control server address becomes a `tailscale up`
argument, so it is checked against one strict pattern (`LOGIN_SERVER`) on the
form, on the server and again where the argument is built.

The gateway sends the computer's address as a SOCKS5 IPv4 address, or as a name
(an IPv6 address, a MagicDNS name) for the connector to resolve on the tailnet.
A literal loopback or link-local address, or `localhost`, is refused: through
the connector it would be the connector's own services.

### Reachability

`checkReach` asks the gateway (`POST /desktop/probe` on the sidecar) to make
the same dial a session would and close it; a session that fails or connects
records the same verdict. The verdict (`model/reach.ts`, mirrored by
`dialVerdict` in the gateway and held together by a test) is shown with the
button that fixes it: `privateNetwork` (a mesh VPN address such as 100.64.0.0/10
or `*.ts.net` that times out), `noAnswer`, `refused`, `unresolved`,
`jumpUnreachable`, `jumpLogin`, `jumpIdentity`, `jumpForward`, `connectorDown`,
`networkOff`.
The computer card exposes `reach` and `reachCheckedAt` for a list or a table.

Later phases:

1. **Agent per PC** (the NetBird / RustDesk model: Polaris desktop dials out,
   so no inbound route or VPN is needed) is underway as remote support,
   `docs/remote-support-plan.md`: wire format, end-to-end encryption, the
   relay and the DB/permissions groundwork are built (P0-P1). The first
   visible path to it is controlling a screen shared in a chat call (consent,
   always-visible indicator and Stop, control), reusing these same sessions,
   permissions and audit with `origin: "call"`. Helping somebody by code or
   link is in the app (Help someone) and in Polaris desktop (Get help), with
   no account needed to be helped; see section 13 of that plan.
2. **Other mesh connectors**: plain WireGuard, NetBird or ZeroTier, the same
   way the tailnet connector works. Not built.

## Parity list (Apache Guacamole as the reference)

| Guacamole feature                            | Phase 1                                              |
| -------------------------------------------- | ---------------------------------------------------- |
| RDP, VNC, SSH                                | yes (SSH via the server terminal)                    |
| Connections shared with users and groups     | yes (share dialog, with time windows and use counts) |
| Saved or prompted credentials                | yes                                                  |
| Clipboard                                    | yes                                                  |
| Dynamic resolution                           | yes                                                  |
| Full screen, Ctrl+Alt+Del                    | yes                                                  |
| Connection history                           | yes                                                  |
| Session recording                            | no                                                   |
| File transfer, drive, printing, audio        | no (later)                                           |
| Connection sharing (watch someone's session) | no                                                   |
| Wake-on-LAN                                  | no                                                   |

## Prior art

Network paths (researched 2026-12-06): Apache Guacamole and Devolutions
Gateway put the gateway inside the network; MeshCentral, RustDesk, Teleport and
Cloudflare Tunnel run an agent that dials out; Tailscale (userspace mode with
its SOCKS5/HTTP outbound proxy, tsnet), Headscale, NetBird and ZeroTier join the
server to a mesh; OpenSSH's ProxyJump is the jump host. The jump host is the one
that works with nothing new on an existing install, so it shipped first. The
tailnet connector follows Tailscale's own guidance for a program that cannot
load a VPN (userspace networking with `--socks5-server`,
https://tailscale.com/kb/1112/userspace-networking, and the image's `TS_*`
parameters, https://tailscale.com/docs/features/containers/docker/docker-params);
tsnet would embed the node in the program, but the gateway is Node, not Go.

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

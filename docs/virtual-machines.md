# Virtual machines

An optional app (`dashboard/apps/virtual-machines`, host API 1.26): virtual
machines and containers on Incus, filed into the Servers rail by its manifest
(`sections[].rail: "servers"`) and served at `/x/virtual-machines`, so it works
whichever address Servers itself lives at.

## Connecting Incus, with no terminal

- **One of my servers.** Polaris signs in over the enrolled server's SSH
  session (root or password-less sudo), installs Incus from the distribution's
  packages when asked (Ubuntu 24.04+, Debian 13, Fedora, Arch), runs
  `incus admin init --auto` on a fresh install, has it listen on
  `127.0.0.1:8443` when it listens nowhere, and trusts a client certificate
  Polaris made for it (sent on stdin). The API is then reached through that SSH
  session (`forwardOut`), never over the network. Every command is a fixed
  argument list quoted word by word.
- **An Incus I run.** A trust token made there (`incus config trust add
  polaris`) is pasted once. It names the server's certificate fingerprint,
  which is pinned; the token is presented as `trust_token`.

The client key is sealed with `host.appSecrets` (the instance master key) and
never logged. Every TLS session checks the server certificate's SHA-256
against the pin before a byte of the request is written.

## What it does

Create from the catalogue (Linux images from images.linuxcontainers.org, or
Windows from the person's own ISO, brought in from an https link through the
host's guarded fetch), CPU/memory/disk, start/stop/restart/delete,
snapshots (take, restore, delete), usage (CPU, memory, disk, addresses), the
machine's screen (`console?type=vga`, refreshed while open), its console log,
and an interactive serial console in Polaris's terminal (`incus console` run as
root over the server's SSH session through a `host-command` ticket) for the
account that enrolled that server.

Windows is never activated by Polaris. The person's own product key (sealed) or
KMS host is kept beside the machine. macOS and the iOS Simulator are listed as
needing an enrolled Mac.

Through the manifest: permissions `virtual-machines.use` / `.manage`, the
Servers rail section, an Overview card, four automation events
(`instance-created`, `-started`, `-stopped`, `-deleted`) and two MCP tools.

## Engines

`src/lib/engine/types.ts` is the interface the screens, actions and tools use;
`incus.ts` implements it. A Proxmox engine implements the same interface with
its own client and credentials.

## Not exercised here

No Incus ran on the development machine: the engine is tested against an
HTTPS stand-in of the API (`apps/web/test/virtual-machines`), and the SSH
install path, the console ticket in the sidecar and the ISO import have not run
against a real server.

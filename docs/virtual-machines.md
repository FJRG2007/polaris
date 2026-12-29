# Virtual machines

An optional app (`dashboard/apps/virtual-machines`, host API 1.26): virtual
machines and containers on Incus, filed into the Servers rail by its manifest
(`sections[].rail: "apps"`) and served at `/apps/servers/virtual-machines`, beside the
Servers screens.

## Connecting Incus, with no terminal

- **One of my servers.** Polaris signs in over the enrolled server's SSH
  session (root or password-less sudo), installs Incus when asked (from its
  maintainers' packages on Ubuntu 22.04+ and Debian 12+, their key pinned in
  `src/lib/install-plan.ts`; the distribution's own on Fedora and Arch), runs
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

Create from the catalog (Linux images from images.linuxcontainers.org, or
Windows from the person's own ISO, brought in from an https link through the
host's guarded fetch), CPU/memory/disk, start/stop/restart/delete,
snapshots (take, restore, delete), usage (CPU, memory, disk, addresses), the
machine's screen (`console?type=vga`, refreshed while open), its console log,
and an interactive serial console in Polaris's terminal (`incus console` run as
root over the server's SSH session through a `host-command` ticket) for the
account that enrolled that server.

- **Pause and resume** (`freeze` / `unfreeze`): the machine keeps its memory and
  gets no CPU. **Pause when nobody uses it** (`vm_idle`, `src/lib/idle.ts`,
  `idle-pass.ts`): a job reads every machine with a wait once a minute and
  pauses it after that long under 5% of one CPU and 8 KiB a minute of traffic.
  A gap in the readings counts as use. Running a command, opening a file or the
  console from Polaris brings it back; traffic from outside does not.
- **Copy** a machine as it is, without stopping it (from a snapshot taken for
  the copy and removed after it), or from any of its snapshots.
- **Resize**: CPU and memory while it runs where the guest can take it; a disk
  only grows.
- **Automatic snapshots** are Incus's own (`snapshots.schedule`,
  `snapshots.expiry`), so they are taken with Polaris off too.
- **Commands and files** inside a machine need `virtual-machines.manage`: both
  act as its administrator. A virtual machine needs the Incus agent for them,
  which the Linux images carry.
- **Move to another hypervisor** (`src/lib/moves.ts`), the streams carried
  through Polaris so the two servers never have to reach each other. A virtual
  machine keeps running all the way when both servers have Incus 7.7 or later
  (`instance_migration_keep_paused`: before it, the original carried on after
  the move and what it wrote was lost) and it started with
  `migration.stateful`, which every new one has. Anything else is copied while
  it runs and stopped only for what changed meanwhile, which the reader agrees
  to first. The machine is never on in both; `vm_move` holds the moves under
  way, and a job each minute finishes or undoes the ones a restart cut short.
  It keeps its address only on a network both servers share (a bridge onto the
  LAN), not on one Incus runs by itself.
- **Activity** (`vm_operation`): what was done, to what, by whom and how it
  ended, for ninety days. A command's text is never kept.

Windows is never activated by Polaris. The person's own product key (sealed) or
KMS host is kept beside the machine. macOS and the iOS Simulator are listed as
needing an enrolled Mac.

Through the manifest: permissions `virtual-machines.use` / `.manage`, the
Servers rail section, an Overview card, six automation events
(`instance-created`, `-started`, `-stopped`, `-paused`, `-resumed`, `-deleted`)
and ten MCP tools: list, power, create, copy, move, delete, snapshot, run a command,
read and write a file. Screens and tools go through the same operations
(`src/lib/machines.ts`).

## Engines

`src/lib/engine/types.ts` is the interface the screens, actions and tools use;
`incus.ts` implements it. A Proxmox engine implements the same interface with
its own client and credentials.

## Not exercised here

No Incus ran on the development machine: the engine is tested against an
HTTPS stand-in of the API (`apps/web/test/virtual-machines`), and against two
real Incus servers with real virtual machines on GitHub's runners
(`virtual-machines-e2e.yml`). the SSH
install path, copying, pausing, commands and files on a real machine, the console ticket in the sidecar and the ISO import have not run
against a real server.

# polaris-hostd

The privileged host daemon for Polaris. It serves the **hostd HTTP API v1** and
lets the dashboard container broker operations it cannot perform from inside its
sandbox: reading and writing host files, and mounting network shares.

## The edition model

Polaris ships as **one image**. What that image can do depends on whether
`polaris-hostd` is running on the host:

- **Sandboxed edition** - the dashboard runs alone in its container. It sees
  only what is bind-mounted into it and cannot touch the host directly.
- **Full edition** - `polaris-hostd` runs on the host (as root) with its Unix
  socket bind-mounted into the dashboard container. The dashboard detects the
  socket, authenticates with the per-run token, and unlocks host filesystem
  access, native mounts, and (later) container/orchestration control.

The daemon is the switch. No separate build, no feature flags in the image -
its presence flips the behavior.

## Design

Deliberately dependency-light and static-musl friendly, matching the rest of
the Polaris fleet:

- Hand-rolled minimal HTTP/1.1 over `std::os::unix::net::UnixListener` (and
  `std::net::TcpListener` for the fallback). No hyper/axum/actix.
- Only `serde`/`serde_json` are pulled in. The token CSPRNG reads
  `/dev/urandom` directly (no `rand`); the constant-time compare is hand-rolled.
- One request per connection (`Connection: close`), one thread per connection.
- Every input is treated as hostile because the process runs as root.

## Transport and auth

| Variable | Default | Purpose |
|---|---|---|
| `POLARIS_HOSTD_SOCKET` | `/run/polaris/hostd.sock` | Unix socket path (mode 0660). Parent dir is created; a stale socket is unlinked on start. |
| `POLARIS_HOSTD_ADDR` | _(unset)_ | Optional TCP fallback, e.g. `127.0.0.1:16081`. Bound only when set. |
| `POLARIS_HOSTD_TOKEN_FILE` | `/run/polaris/hostd.token` | Where the per-run bearer token is written (mode 0600). |
| `POLARIS_HOSTD_MOUNT_ROOT` | `/mnt/polaris` | Allowlist root for mount targets. |
| `POLARIS_HOSTD_DOCKER_SOCKET` | `/var/run/docker.sock` | Docker Engine socket the `/v1/docker` proxy forwards to. Only this daemon touches it. |
| `POLARIS_HOSTD_AUTOUPDATE` | `true` | Set to `false` to report auto-update as unavailable and refuse `/v1/update`. |
| `POLARIS_HOSTD_UPDATE_CMD` | _(unset)_ | Shell command run detached by `/v1/update`. Operator-set only; no request input reaches it. Unset -> `/v1/update` reports `501`. |

A fresh **256-bit bearer token** is generated on every start and written to the
token file. **Every** request (including `/v1/health`) must carry
`Authorization: Bearer <token>`; the token is compared in **constant time**.
Missing or wrong token -> `401`.

## API v1

All paths are prefixed `/v1`.

| Method | Path | Description |
|---|---|---|
| `GET` | `/v1/health` | `{ version, capabilities: { hostFilesystem, nativeMounts, docker, deploy, privateNetworks, privateNames, limitedNetworks, kubernetes, systemd, autoUpdate, diskHealth } }`. Capabilities are probed from the host on each call. `hostFilesystem` is always `false`: there is no raw host-file API (it was removed; it could reach the whole disk and nothing used it), and the key stays for dashboards that require it. `diskHealth` is always `true`; a dashboard newer than this daemon has no reading of this machine's disks until it updates. |
| `GET` | `/v1/host/disk-health` | Reads this host's disks for the NVMe health log, the kernel's I/O errors and each ext4 filesystem's error count (`smartctl` too when installed, never required). `200` `{ available: true, report }`. The read runs on its own thread; `504` if it does not return within 20 s - a controller that has stopped answering. |
| `POST` | `/v1/mounts` | Body `{ id, kind: "smb"\|"nfs", source, target, options? }`. Mounts under the mount root. `201` with `{ id, mountpoint }`. |
| `DELETE` | `/v1/mounts/<id>` | Unmount the target created for `<id>`. |
| `POST` | `/v1/update` | Run the operator-configured update command (`POLARIS_HOSTD_UPDATE_CMD`) detached. `202` `{ status: "started" }`. `403` if auto-update is disabled; `501` if no command is configured. No request input reaches the command. |
| `POST` | `/v1/host/dish` | One of the Starlink dish's two reads (`{ request: "status" \| "history" }`), asked from the host's network. Adds a `/32` route to the dish when a container network's bridge covers its address. |
| `POST` | `/v1/docker` | Allowlisted Docker Engine API proxy. Body `{ method, path }`; permitted calls are read-only inspection (`_ping`, `info`, `version`, `containers/json`, `containers/<id>/json`, `containers/<id>/stats`, `system/df`, `volumes`, `networks`), container lifecycle (`start`/`stop`/`restart`/`DELETE` on one container), reclaiming regenerable disk (`build/prune`, `images/prune`), and removing one named volume, one Polaris-private network (`polaris-net-*`), or one kept release image. Returns `200` `{ status, body }` (the Docker status and raw response); `403` if not allowlisted; `502` if the socket is unreachable. |
| `POST` | `/v1/deploy/dirs` | List the application compose directories under the deploy root (`polaris-<8 hex>[-marker]`) that `compose down` left behind. `200` `{ projects: string[] }`. |
| `POST` | `/v1/deploy/dirs/remove` | Body `{ project }`. Remove one compose directory, refused (`409`) while any container still carries that project's label. `200` `{ removed: boolean }`. |
| `POST` | `/v1/host/security` | Body `{ action: "audit"\|"updates-status"\|"updates-on"\|"updates-off"\|"reboot-schedule"\|"reboot-now"\|"reboot-cancel"\|"packages-fix"\|"package-versions"\|"package-hold"\|"package-unhold"\|"package-rollback"\|"firewall-status"\|"firewall-apply"\|"firewall-confirm"\|"firewall-off"|"ssh-status"|"ssh-apply"|"ssh-confirm"|"ssh-off", package?, version?, apply?, ports? }`; `package` only on the package actions and `version` only on a rollback, both checked against the dpkg/rpm character set and passed to the script as positional words (400 otherwise). `apply` (an id, 8-64 hex digits and dashes) only on `firewall-apply`/`firewall-confirm`/`ssh-apply`/`ssh-confirm`, `ports` (1-512 `tcp:N`/`udp:N`) only on `firewall-apply`. The firewall actions read, apply, confirm or remove the host's default-deny nftables table `inet polaris_host` (input only; container, VPN and VM interfaces are never filtered); an apply always opens every SSH listener and undoes itself after 120 s unless `firewall-confirm` arrives with its id. The SSH actions read, apply, confirm or remove the drop-in `/etc/ssh/sshd_config.d/00-polaris.conf` (password and keyboard-interactive sign-in off, root narrowed to a key); an apply refuses when no login account has a key, checks `sshd -t` and the effective `sshd -T` values before reloading sshd, and undoes itself after 120 s unless `ssh-confirm` arrives with its id. Runs one fixed `docker run` for the Security scans app's hardening audit, automatic security updates switch, the restart that finishes them (04:30 host time, or a minute from now on `reboot-now`; only when the host says one is pending), or applying the pending security updates now; no request input reaches the command. `200` `{ exitCode, output }`. `409` while another host security action is still running; `504` if it ran too long and was stopped. |
| `POST` | `/v1/host/security/image` | Body `{ action: "export", volume, image }` \| `{ action: "packages", volume }` \| `{ action: "list" }` \| `{ action: "remove", volume }`. Exports an image built on this host into a short-lived `polaris-secscan-image-*` volume at `/in/image.tar` for a scan to read, copies the host's package database (read-only, no network) into one at `/in/root` (`200` `{ copied: true }`), lists those volumes, or removes one. `200` `{ size }` for `export`, `{ volumes }` for `list`, `{ removed: boolean }` for `remove`. `404` if the image does not exist; `409` while another host security action is running; `507` if there is not enough free disk; `504` if the export took too long and was stopped. |
| `*` | `/v1/k8s/*`, `/v1/systemd/*` | Future control planes. **Stubs -> `501`**. |

Unknown route -> `404`. Malformed JSON or failed validation -> `400` with a
safe, generic message (internal error detail is never leaked).

### Security properties

- **Path confinement** - mount targets and deploy paths are resolved against
  their allowlist root with two defenses: lexical rejection of `..`/NUL/absolute
  components, then canonicalization of the deepest existing ancestor checked to
  remain under the canonical root (which also defeats symlink escapes). Escapes
  -> `403`.
- **No shell** - `mount`/`umount` are invoked with an **argument vector** via
  `std::process::Command`; no string is ever passed to a shell. Mount fields are
  additionally rejected if they contain shell metacharacters or NUL (defense in
  depth). `kind` selects the `-t` filesystem type, so no client string reaches
  it. Ids are held to an `[A-Za-z0-9_-]` allowlist.
- **One mount id, one call at a time** - `/v1/mounts` requests for the same id
  are serialized behind a per-id lock, and each call's SMB credentials file
  gets its own unique name. Two requests to mount the same share (the
  dashboard asks on every read of it) used to race: the first to finish
  deleted the credentials file the second's `mount.cifs` had not opened yet.
  A different id is never held up by it, so a share that is unreachable and
  retrying its connect does not block an unrelated mount.
- **A live mount catches up on a flag it was mounted without** - mounting an
  id that is already up answers `201` without re-mounting, but if the live
  mount is missing an option this call now asks for (e.g. `mfsymlinks`, so a
  share mounted before Polaris turned links on refuses them until something
  remounts it), it is `remount`ed in place once per id and option set, which
  changes the options every container's bind of the share sees without
  detaching it. A remount the kernel refuses leaves the mount as it was and is
  only logged.
- **Docker proxy least privilege** - the web container is never given the Docker
  socket (it is root-equivalent). `/v1/docker` forwards only a fixed allowlist of
  read and lifecycle calls; `create`, `exec`, image pulls, and arbitrary runs are
  refused. Forwarded paths must be printable ASCII with no spaces, which blocks
  CRLF request-smuggling into the socket, and `<id>` segments are charset-checked.
  No request body is ever relayed.
- **Bounded input** - control (JSON) bodies are capped at 16 MiB; the request
  head is capped at 64 KiB; body reads are bounded to `Content-Length`.
- **No internal detail in responses** - a host-side failure (compose up, exec,
  mount, umount) answers with a fixed generic message; the `io::Error` and the
  host path behind it go to the daemon's stderr instead
  (`docker compose logs hostd`, or `journalctl -u polaris-hostd` under the
  systemd unit). The exception is a mount helper's own diagnostic - "Host is
  down", "Permission denied" - which is passed through because it names what an
  operator has to go and fix.
- **No secret logging** - the token is never logged.

## Build and run

Native build (for development):

```sh
cargo build -p polaris-hostd
```

Static musl cross-build (production, both server arches):

```sh
crates/polaris-hostd/build/cross-build.sh
# or a single target:
crates/polaris-hostd/build/cross-build.sh x86_64-unknown-linux-musl
```

Install the systemd unit from `build/polaris-hostd.service` (expects the binary
at `/usr/local/bin/polaris-hostd`).

## Platform note (dev shim)

The daemon targets **Linux**. To keep `cargo build`/`clippy`/`test` green on a
Windows dev machine, the Unix-socket transport, the `0600`/`0660` `chmod` calls,
and the `mount`/`umount` execution are guarded with `#[cfg(unix)]`:

- On non-unix, the Unix listener is absent (only the TCP fallback binds, and if
  no `POLARIS_HOSTD_ADDR` is set the daemon exits with a clear message).
- On non-unix, `chmod` is skipped and token bytes come from a **non-cryptographic
  placeholder** instead of `/dev/urandom` - never used in production.
- On non-unix, `run_mount`/`run_umount` return `501`.

All security-critical logic (constant-time compare, path confinement, mount
field validation, JSON parsing) is platform-independent and unit-tested on every
platform.

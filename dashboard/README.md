# Polaris Dashboard

The Polaris web control plane. A minimalist, dark, unifi.ui.com-style dashboard
that grows app by app behind a top-left app switcher. The first app is an
advanced **Drive**, alongside a Bitwarden-compatible **Vault** (see
[`docs/vault.md`](docs/vault.md)); future apps (Docker/Kubernetes, home
automation, deploys) plug into the same shell.

This pillar is a self-contained npm-workspaces monorepo living beside the Rust
plugins. The privileged host daemon that unlocks host access lives in the root
Cargo workspace as [`crates/polaris-hostd`](../crates/polaris-hostd).

## Host access

Every install runs `polaris-hostd` beside the container: a privileged daemon that
grants native SMB/NFS mounts, host filesystem access, Docker/Kubernetes/systemd
control and in-band updates. Host access is reported as available only once that
daemon actually answers with a valid token; an env var alone never unlocks it.

Without it - a container run by hand, or a host where the daemon cannot start -
the deployment still works: cloud/API and userspace storage providers (SFTP,
WebDAV, S3, Synology/QNAP/TrueNAS APIs) are unaffected, while kernel mounts and
arbitrary host access are disabled and shown as "unlock host access".

## Layout

```
dashboard/
├── apps/
│   ├── web/        # the dashboard (Next.js App Router)
│   ├── places/     # @polaris-app/places, an installable app: cameras, devices, people, alerts
│   ├── calendar/   # @polaris-app/calendar, an installable app: calendars, sync, booking
│   ├── status-pages/     # @polaris-app/status-pages, an installable app: public uptime pages, custom domains
│   ├── translate/        # @polaris-app/translate, an installable app: text translation, browser/Polar/DeepL/Google
│   ├── remote-desktops/  # @polaris-app/remote-desktops, an installable app: office computers over RDP/VNC in the browser (docs/remote-desktops.md)
│   ├── security-scans/   # @polaris-app/security-scans, part of Servers on every install (loaded as a bundle): one-shot scanner containers over hostd and SSH
│   ├── cloud-servers/    # @polaris-app/cloud-servers, part of Servers on every install (loaded as a bundle): create and manage VMs at outside cloud providers
│   ├── landing/    # marketing site (Astro)
│   └── demo/       # seeded, read-only demo of web
└── packages/
    ├── config/         # @polaris/config       edition + capability flags, env schema
    ├── db/             # @polaris/db           Prisma schema, client, migrations
    ├── core/           # @polaris/core         pure domain: schemas, CIDR, tokens, permissions
    ├── auth/           # @polaris/auth         better-auth + roles + invites
    ├── storage/        # @polaris/storage      storage-provider drivers + registry + crypto
    ├── hostd-client/   # @polaris/hostd-client typed client for polaris-hostd
    ├── app-host/       # @polaris/app-host     the dashboard's services, as an installable app sees them
    └── ui/             # @polaris/ui           self-hosted component system + shell
```

Packages depend on each other's built `dist/`; `npm run build:packages` reads
that order out of the manifests and builds each wave in parallel, so no
dependency order needs to be tracked here. App code owns only routing and
composition; anything a second app could reuse lives in a package.

An installable app (`apps/places`) is neither: it never imports the
dashboard's own modules, only `@polaris/app-host` (see
[`docs/installable-apps-plan.md`](../docs/installable-apps-plan.md)).

## Development

```sh
npm install            # from this directory (dashboard/ is the workspace root)
npm run db:generate    # generate the Prisma client
npm run typecheck
npm run lint
npm run test
npm run web:dev        # start the dashboard
```

Docker, one-command install, and auto-update live in
[`docker/`](docker) and [`scripts/`](scripts). Progress is tracked in
[`ROADMAP.md`](ROADMAP.md).

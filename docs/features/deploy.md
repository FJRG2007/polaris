# Deploy

[Leer en español](deploy.es.md) - [Back to the README](../../README.md)

Run apps on your own machines from a Git repository, an image or an upload,
with their databases, volumes and domains. Projects on Vercel, Railway and AWS
sit beside them.

Every picture is the real interface drawn with made-up people and data, and
follows your light or dark setting. Phone-sized versions are in
[docs/assets/media](../assets/media).

## Your projects

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/deploy-light-en-desktop.webp">
  <img src="../assets/media/deploy-dark-en-desktop.webp" alt="Every project with its services and their state">
</picture>

Every project shows its services and whether they are up. Projects belong to
you or to an organization, which is what the switch in the header changes.

## A project's canvas

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/deploy-project-light-en-desktop.webp">
  <img src="../assets/media/deploy-project-dark-en-desktop.webp" alt="A project's services and databases and how they connect">
</picture>

A project is a canvas of services, databases and volumes, with the lines
between them. A project can have several environments, each started empty or
as a copy of another. Changes wait in a banner until somebody deploys them, so
a removed service is not removed until then.

## Releases and logs

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/deploy-logs-light-en-desktop.webp">
  <img src="../assets/media/deploy-logs-dark-en-desktop.webp" alt="A release of a service and its live log">
</picture>

Each service has its deployments, variables, metrics, a console, its files,
volumes, scheduled jobs, notes, settings, security and analytics. A release
streams its log live. When one fails, Polaris reads the log, says what most
likely went wrong, and offers the fix as one press.

## Reaching it

Public access through your own domain with a Let's Encrypt certificate, a
Cloudflare tunnel or a DuckDNS name; services can also talk over a private
network of their own. Every route can sit behind the firewall and an optional
sign-in wall, and every domain is probed for uptime. Databases - Postgres,
MySQL, MariaDB, MongoDB and Redis - are browsed, queried and backed up from
the same place.

## Variables, references and the private network

Each service has its own variables, and an environment has **shared
variables** every service in it can use. A value can point at another one
instead of repeating it:

- `${{shared.KEY}}` - a shared variable of the environment.
- `${{service.KEY}}` - a variable of another service in the same environment,
  named by its service name. A database answers to the same form, with
  `DATABASE_URL` and the rest of its connection details.
- `${{service.POLARIS_PRIVATE_DOMAIN}}` - the name the service answers to on
  the private network.

References are resolved when a service deploys, so it always starts with the
current value. A reference only reaches services of the same environment: a
staging service cannot read a production one. A reference that cannot be
resolved stops the deploy and names the variable.

**Save and redeploy** on a service also redeploys every service in the
environment that reads one of the changed variables through a reference, so a
rotated password reaches everything that uses it in one step.

A variable's menu also has:

- **Share with every service** - moves the value to the environment's shared
  variables and leaves `${{shared.KEY}}` in its place.
- **Seal** - the value can be replaced but never shown again, here, in the raw
  editor or through the API. Services keep receiving it and references keep
  resolving it. A new environment or a copy of the service gets it empty, marked
  *Needs a value*. Sealing cannot be undone.
- **Generator** - `${{ secret() }}` (32 letters and digits), `${{ secret(16) }}`
  or `${{ secret(8, "abc") }}`. Every environment made from this one, previews
  included, gets a fresh random value drawn this way. Typing one of these as a
  value does the same.

Every service answers to `<name>.polaris.internal`, and to its bare name, on a
private network. Environments made from the Deploy screen keep that network to
themselves: a service with no public domain can only be reached by the other
services of its environment. Its private name is edited in **Settings >
Networking**.

### Example: a service only the others can use

A project has two services: `egress-proxy`, an authenticated HTTP proxy, and
`worker`, which sends its outbound requests through it.

1. In `egress-proxy`, add a variable `PROXY_PASSWORD` with a long random value,
   and give it no public domain. Nothing outside the environment can reach it.
2. In `worker`, add:

   ```
   HTTPS_PROXY=http://worker:${{egress-proxy.PROXY_PASSWORD}}@${{egress-proxy.POLARIS_PRIVATE_DOMAIN}}:3128
   ```

3. Deploy `worker`. It starts with the password filled in, and reaches the
   proxy by its private name. The password is typed once, in one place.

To change the password, change it in `egress-proxy` and redeploy both
services: `worker` picks up the new value when it deploys.

## Keeping your servers safe

**Servers > Security** keeps every machine Polaris manages patched and closed,
without being asked:

- **Firewall.** A server with no firewall gets one, as long as nothing it is
  already serving would be cut off and no other firewall is in charge. If the
  server stops answering, the change undoes itself within two minutes. Turning
  it off yourself is respected for good.
- **Security updates.** Automatic security updates are turned on once, unless
  somebody already chose. When an update needs a restart, Polaris schedules it
  for 04:30 server time. If players were on a game server in the last day, or a
  deploy is under way, it asks you first instead.
- **Restart now.** On the **Host** tab, **Restart now** restarts the server a
  minute later to finish its updates; **Cancel restart** still calls it off in
  that minute. The alert clears by itself once the server is back.
- **SSH sign-in.** The review lists every key that can still sign in, by account
  and fingerprint, and marks the one Polaris uses. Password sign-in is only
  turned off when a key still gets in, and undoes itself if it does not.
- **Disk health.** This machine's disks and each server's are checked for
  signs they are failing: NVMe health, the kernel's own I/O errors, a
  filesystem gone read-only. A warning raises a banner and a notification to
  administrators; when it is this machine's own disk, Polaris copies its own
  data off it at once. With a NAS connected and nothing already copying that
  data elsewhere, Polaris also sets up a daily backup to it by default, so a
  dying disk does not lose it.

Each alert opens the exact setting it is about. If the machine Polaris runs on
needs a Polaris update for one of these, the screen says so and offers the
update.

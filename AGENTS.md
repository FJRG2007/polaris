# Polaris

Repo-wide constraints that change how a feature has to be built here. Style and
general engineering rules live elsewhere; this file is only the things that are
specific to this project and that are expensive to rediscover.

This file is read by every coding agent: Codex, OpenCode, Cursor, Copilot and
the rest read `AGENTS.md`, and Claude Code reads it through `CLAUDE.md`. Edit the
rules here, never in a copy.

## Procedures (skills)

Some tasks have a written procedure. Before one of these, read its file and
follow it, whichever agent you are:

- A new or redrawn app logo: `.claude/skills/app-logos/SKILL.md`
- A Minecraft event in Game servers: `.claude/skills/minecraft-events/SKILL.md`
- An optional app under `dashboard/apps/*`: `.claude/skills/polaris-app/SKILL.md`

They live under `.claude/skills` because Claude Code loads them from there on its
own; they are plain Markdown for everyone else.

## The user never touches a terminal

Polaris is installed with one script and run from its interface. After that
install, **the command line is not a requirement for anything** - not updating,
not enabling a feature, not repairing one. The person running it does not open
`.env`, does not edit a file in the checkout, and does not read a container's
logs. Assume they cannot.

So:

- **No screen may ask for a command, a file edit, or a log.** Not "set X in
  `.env`", not "re-run the installer", not "check the such-and-such container".
  If Polaris can do the thing, it does it; if it cannot, the screen says what is
  wrong in terms of what the reader can see, and offers the button that fixes it.
- **A feature is not shipped until it works with no setup.** Anything that needs
  a value only a script can write is switched off everywhere and cannot be
  switched on.
- The exception is what genuinely is not Polaris's to do - a rule in the
  operator's own router, a DNS record at their registrar. Those are named
  precisely, with the values to type, and checked from here so the screen can say
  when they start working.

## Who configures what

**Setting up how Polaris talks to an outside service is the administrator's job,
never a user's.** A provider app (client id and secret), an API key, a redirect
address, a developer-dashboard step - all of it lives in the admin screens
(Integrations), and nothing on a personal screen (account, connections,
profile) asks a user for it, offers it, or explains it. A user only connects
or disconnects their own account through what the administrator set up.

- When the administrator's setup is missing or refused, a user is told the
  administrators know; only an administrator is shown the provider's reason.
- A provider limit (Spotify's five accounts in development mode, say) is
  explained on the admin screen with what the administrator can do about it,
  never answered by handing users a way to bring their own credentials.

## One way to build a rule

**Every "when this happens, do that" screen is the same screen.** Places
automations are the reference, and Mail filters follow them; CRM workflows and
any rule builder added later (chat, drive, deploy, tasks) use the same
pieces - the list of rules with their on/off switch and last run, the editor
that reads as a sentence (when -> if -> then), the condition and action rows,
the test/preview and the run history - from shared components, never a
lookalike drawn again inside one app. Someone who has written one rule in
Polaris has learned to write all of them.

## How a deployment actually gets your change

**An installed Polaris is only ever updated from the Update button in Settings.**
The operator does not re-run `install.sh`, and does not run `update.sh` by hand.
Assume they never will.

That button reaches the updater script only in the **full** edition: the
dashboard asks hostd for `/v1/update`, hostd runs `POLARIS_HOSTD_UPDATE_CMD` (a
throwaway `polaris-updater` container that runs `sh scripts/update.sh`), and that
script is what calls `reconcile_env` to add new keys to `.env`. In the **limited**
edition there is no hostd, the command is empty, `/v1/update` answers 501, and
**`.env` is never reconciled at all**. The command also has the host repo path
baked in at install time, so an install predating that has an empty one.

It follows that:

- **A feature must work with the environment an existing install already has.**
  Anything that only works once a new variable appears in `.env` is a feature that
  is switched off on every deployment in the world, and the operator has no way to
  switch it on that you have told them about.
- **Every new setting needs a working default in code**, not only in
  `.env.example`. `.env.example` is documentation and a seed for fresh installs;
  it is not a delivery mechanism.
- **A secret two containers share must not travel through `.env`.** Put it on a
  volume both mount and have the dashboard write it at startup, so it exists on
  first boot and repairs itself on every boot after.
- If a screen has to explain that something is missing, it names the update or the
  command that fixes it. It never tells the operator to go and configure
  something Polaris was supposed to set up for them.

## The browser extension ships only as a release

**An extension change is not delivered until a new `extension-v*` release
exists**, because installed copies update from releases and nothing else. So
every PR that changes what `dashboard/apps/extension` ships bumps `version` in its
`package.json` (and the lockfile entry); the `Extension version check` workflow
(`extension-version-check.yml`, job `bumped`) fails a PR that does not. Once the
bump reaches main, `extension-auto-release.yml` tags it and starts the release by
itself. **Never ask the operator before a release** - the merged version is the
decision.

## The edge

Traefik ranks routers by **the length of the rule** unless a priority says
otherwise, and the dashboard's own host rule is long enough to outrank every path
router in the deployment. **Give every router an explicit `priority`.** The
ordering in use: 200 the backup relay's hostnames on a server's edge, 150 that
edge's route to its certificate challenges, 110 guarded call path, 105 the
developer API's own hostname (`api-host-edge.ts`: above the host-less prefixes so
they do not answer on it, which its one-host rule keeps from reaching any other
name), 103 the shell-host service's server shells (`/api/deploy/ws` with `?shell=1`,
the same way), 102 the desktop-gateway service's `/api/deploy/ws/desktop` (present only
while that container is healthy, so desktop sessions fall back to the 100 below
when it is not), 100 path prefixes with no host of their own (`/api/deploy/ws`, `/livekit`,
the router app's `/inform` for an access point or switch it manages natively), 99
everything an isolated network's subnet asks for on 443, sent to the dashboard
(`ClientIP`, `leg-edge.ts`: above every router an app has here), 60 the tailnet app paths
(`/.polaris-ts/<port>/` on the machine's ts.net name), 50 the dashboard's public hostnames and an
installed app's own custom-domain routes, 20-45 a deployed app's routers (40 for
a hostname, +5 under a path prefix, -20 for a wildcard, +1 for a path-scoped
limit; 100 instead of 40 when pushed onto a server's edge) with each one's
exposure deny router 8 above it (`exposure-deny.ts`, so at most 53 here and 113
there), 10 the compose-label catch-all.

One malformed file in Traefik's dynamic directory freezes the whole edge on its
last good configuration, silently. Generated route files are rendered by a pure
function so they can be asserted in a test.

**Every write into that directory goes through `writeDynamicFile`**
(`apps/web/src/lib/traefik-dynamic.ts`), never a direct `fs.writeFile`: a plain
write truncates before it writes, so a failed or interrupted one leaves the file
empty, and an empty `polaris-apps.yml` is every deployed domain answering
Traefik's own `404 page not found` while the containers behind them are up.
`writeDynamicFile` writes to a unique temp name in the same directory and renames
it over the target, which Traefik's file provider never observes and a failed
write never truncates. The health probe (`lib/domain-health-probe.ts`) also treats
that edge 404 - and the vacant page - as down rather than up, and republishes the
app routes itself the first time it finds an address unrouted, since that is the
one outage here Polaris can end without a terminal.

**An installed app can own edge routes too**, through
`apps/web/src/lib/app-edge.ts`: one dynamic file of its own,
`polaris-app-<id>.yml`, written and cleared with `writeAppEdge`/`clearAppEdge` -
both going through `writeDynamicFile` like every other edge file, never a direct
write. The app renders its own routes as a pure function (asserted in its own
test, e.g. Status pages' `renderStatusEdge`) and calls only `writeAppEdge` on
every change and `clearAppEdge` on uninstall; emptied to `http: {}` rather than
deleted, since an absent file is a case `writeDynamicFile`'s rename does not need
to handle. `edgeHostnameTaken` is how an app checks a hostname before accepting
it: taken by the dashboard's own public names or by a deployed domain.

**A PROXY header is believed from one place: the relay's end of
`polaris-relay-edge`.** That network is internal, with a fixed subnet, and only
the edge and the relay's house end join it (`docker-compose.yml` and
`RELAY_EDGE_ADDRESS` in `backup-access/relay.ts` hold the same address). Never
trust a shared bridge's range: a public IPv6 visitor reaches a published port
from that bridge's gateway and could forge any address, and so could every
deployed app on `polaris-proxy`.

**The `/inform` router's own IP allowlist is not enough**, for the same reason:
a sibling container on `polaris-proxy` can also source from a private address.
The dashboard is not on that network and cannot list its subnet, so "private
minus my own bridges" is not enough either. `informSource()`
(`lib/router/equipment/inform/source.ts`) takes the one hop the edge wrote
(X-Forwarded-For equal to X-Real-Ip) and accepts it only inside the /24 of a host
LAN address the mDNS responder published: Docker never allocates a network that
overlaps a route the host has, so no container address can be in it. The
dashboard's own subnets and the relay network are refused on top. Adopting a
waiting device also needs the operator to confirm its MAC and address, and the
server refuses if the entry's address changed since.

## The browser bundle never carries this machine's paths

Webpack compiles a bare `import.meta.url` to the module's absolute `file://`
path on whichever machine ran the build. pdf.js reads it (in a Node-only canvas
factory), so without the fix below every client that loaded it downloaded the
builder's disk layout - account name included.

- **The client webpack compilation answers `import.meta.url` with a
  workspace-relative path instead**, via a plugin
  (`PortableImportMetaUrl`, `apps/web/scripts/portable-import-meta.mjs`) wired
  into the `webpack` hook in `apps/web/next.config.mjs` for `!isServer` only -
  the server compilation keeps the real path, which `createRequire` needs.
- **The web app's `postbuild` script re-checks this regardless**
  (`apps/web/scripts/check-client-paths.mjs`, asserted by
  `apps/web/test/build/client-paths.test.ts`): it scans every text asset under
  `.next/static` for the workspace root and the home directory, in every
  spelling a bundler writes a path, and fails the build if either one is
  still there. A new dependency that reads `import.meta.url`, `__filename`, or
  bakes a source path into an error string is caught here even if nothing
  above knew to handle it - never silence or narrow this check to make a build
  pass.

## Anything shared goes to Polaris people

Polaris knows the reader's friends, contacts, groups and organization members.
So **every code, link, invitation, access grant or share offers "Send to" a
Polaris person or group** next to Copy - never only a value to paste somewhere
else. The owner has had to ask for this on screen after screen; it is part of
the feature, not a follow-up.

- Pick people with the shared `PeoplePicker` (server search, friends and recent
  chats first, groups too), never a free-text username box.
- Send through the existing `messages.send` path as a **card** in a direct
  message, like the game server and party invite cards: the same read, notify
  and E2EE as a typed message, never a side channel or an email.
- The card carries what the recipient needs to act in one tap (open, join,
  accept) and shows its live state (waiting, used, expired, revoked).
- When the thing can be limited to who was invited, the invitee's Polaris
  account is the key and the code or password is only the fallback.
- A code people type has one fixed format (fixed length, digits only, grouped
  for reading) and is entered with the shared `CodeInput`, so a complete code
  submits by itself as a 2FA code does, and a paste fills every box.

## Every chat is Polaris's chat

Anywhere people write to each other - a game's match, a call, a document's
side panel, a support thread, an app of our own - the conversation is drawn
with the chat's own components, with everything the chat already does
(mentions, reactions, replies, edits, attachments, emoji, read state, the
composer's shortcuts, moderation). A chat written for one screen is the cheap
copy that misses half of that and drifts from the rest.

- **An app reaches them through `hostUi`**, the way it reaches the avatar or
  the file picker: when a piece of the chat it needs is not offered there yet,
  offer it there, never redraw it in the app.
- **What only that place adds** (a game's quick reactions, bubbles over a
  table) is built on top of the chat's components, not beside them.

## Polaris works with no internet

Polaris runs on the operator's own network and must keep working when that
network has no way out to the internet (an office, a plant, a government site).
Every feature that only involves machines on the local network - signing in,
chat, calls, remote help between two computers, files, devices - works over the
LAN alone: no public STUN/TURN, CDN, font, map tile, license or update check in
its path, and no step that waits on one before falling back. Anything that truly
needs the internet says so on screen and the rest of the page keeps working.

The reader never chooses between "local" and "internet". Polaris picks the path
itself, for the most stable and fastest one available, and switches without a
visible step. It does so with one bounded decision, not with loops that retry,
reconnect or flip between paths: that is how calls ended up dropping and
reconnecting in a cycle.

## Lists grow

Anything drawn from data - servers, repositories, accounts, members - can be
thousands. Never lay such a list out as buttons, chips or tabs: use `Select` from
`@polaris/ui`, which turns into a search from 12 options and draws at most 200
rows. Query it with a `take`. A set with no sane upper bound needs a search on the
server, because a picker only searches what it was sent.

A picker whose options name a brand passes `searchable` and gives each option a
sourced mark instead of a redrawn icon - see `docs/notes/brand-pickers.md`.

## An add dialog refuses a repeat, not just its own save

Every "add" screen that keeps a list - hosts, servers, router equipment,
router sites, router queues, WireGuard
interfaces and peers, VPN servers, email senders, mail-server domains, NAS shares,
network-filter devices, external analytics sites, notification destinations,
task statuses, project and signed webhooks, and Drive limit overrides -
shares one comparison instead of each writing its own:
`listEntryKey`/`emailEntryKey`/`findListed` in `apps/web/src/lib/list-entry.ts`.
An address compares with its scheme, host case, a trailing dot or slash and the
scheme's default port ignored (`https://x/`, `x` and `http://x:80` are one
entry); its path and query keep their case, since a webhook's token lives
there. An email compares trimmed and lowercased.

- **The dialog checks the list it already holds, as the value is typed**, and
  keeps Add disabled on a match; `AlreadyListed`
  (`apps/web/src/components/already-listed.tsx`) names the existing entry with
  a "Show it" link that closes the dialog with focus on that entry's own row
  (`listedRowId` plus `useRevealListed`), never back on the Add button. The
  router's queue and WireGuard dialogs compare against the page's own list.
- **A list whose values the page never holds asks the server instead, while
  typing.** Notification destinations and both kinds of webhooks store their
  target encrypted, so the dialog has nothing local to compare against;
  `useServerListed` (same file) asks once typing pauses (350 ms), keyed by the
  typed value, and drops an answer that arrives for a value already changed.
  A failed ask reads as "not listed", since the save checks again regardless.
  A passkey's name asks the same way for a different reason: the passkeys
  table reads a page at a time from the server, so the dialog never holds
  every name to compare against either - `passkeyNameTakenAction`
  (`passkey-actions.ts`) answers it with `findPasskeyNamed`
  (`lib/passkey-directory.ts`), which narrows by the name's longest word
  before comparing whole (`passkeyNameKey`), bounded by the same
  `LISTED_SCAN_LIMIT`, rather than going through `listEntryKey`/`findListed`.
  A Drive limit override asks the server for the same reason - the admin
  table reads a page at a time, filtered by a search, so the dialog never
  holds the full list either - but its scope and subject already form a
  unique key, so `driveOverrideListedAction` (`drive/settings/limits-actions.ts`)
  answers with a direct lookup (`findOverride`, `lib/drive/limits-service.ts`)
  instead of a scan.
- **The server checks again on save**, because the dialog's list can be stale,
  and for notification destinations and both kinds of webhooks it is the only
  place a repeat can be caught at all - their URL is stored encrypted, so the
  page never holds it. A check the database cannot do itself (the value is
  encrypted, or the comparison is loose) reads the newest `LISTED_SCAN_LIMIT`
  (500) rows instead of every one. A passkey's name is checked again by the
  registration ceremony itself (`assertPasskeyNameFree`, `packages/auth/src/auth.ts`).
  A Drive limit override's add path (`saveOverride`'s `adding` option,
  `lib/drive/limits-service.ts`) inserts instead of upserting, and leans on
  the scope/subject unique index itself - a clash raises
  `DriveLimitRefused("listed")` from the constraint (Prisma code `P2002`),
  never a scan. Router queues and WireGuard are re-read from the router itself
  (`queue-service.ts`, `wireguard-service.ts`), the source of truth there.
- **Adding or renaming an external analytics site runs inside a transaction
  under a per-owner `pg_advisory_xact_lock`** (`analytics-service.ts`), with
  the hostname check inside that lock, so two requests racing at once cannot
  both pass.
- **A task status's name is checked the same way, for the same loose-comparison
  reason.** `refuseTakenStatusName` (`lib/tasks/space-service.ts`) takes a
  per-space `pg_advisory_xact_lock` inside the create/update transaction, then
  reads every status in the space - never `LISTED_SCAN_LIMIT`, since a space
  holds only a handful - and compares by `statusNameKey`
  (`lib/tasks/status-name.ts`: trimmed, case-folded), the same key the dialog's
  `findListed` call uses. Renaming a status to the name it already has is not a
  clash with itself, and an existing pair of statuses that already shared a
  name from before this check existed is left alone until one of them is
  renamed.
- A new add dialog with a list of its own reuses this pair instead of writing
  another comparison; `findListed` takes the entry's own `keyOf`, so a list of
  objects - not bare strings - still compares through the same key.

## A password field fills itself in, one way

A new password field's "Generate" button, what each context generates, and the
Wi-Fi breach check on top - see `docs/notes/password-generate.md`.

## The network never depends on Polaris

Restarting, updating or losing Polaris must not take down the internet, the LAN
or the Wi-Fi, not even for a moment.

- **The router and the access points hold everything they need to run alone**:
  addresses, DHCP, DNS, routes, line checks, Wi-Fi keys. Nothing a device needs to
  get online may be answered only by a Polaris container.
- **Boot and update code never writes to a router or an access point.** Only an
  Apply somebody pressed does.
- **An Apply leaves alone what would interrupt a connected device**, and where it
  cannot, the confirmation says so before anything is sent. `vlan-filtering` is the
  known one: MikroTik warns it can reset the switch chip and drop every Ethernet
  port, so it is set only for a network with a port of its own
  (`needsVlanFiltering` in `lib/router/equipment/networks.ts`).

## Agent session environment

The host daemon refuses to start a container if any environment value contains
a control character (`crates/polaris-hostd/src/deploy.rs`), and the error names
the variable, not the value - `env value for POLARIS_HOOK_SCRIPT contains a
control character` is what a reader saw on screen before this was fixed, for a
value they never typed.

- **A value that is a file's contents has a newline by definition**, so it
  cannot go into the boot environment as-is. The hook script, the hook
  settings and the MCP config are each base64-encoded with `asFile()`
  (`apps/web/src/lib/agents/session-runtime.ts`) and decoded back to a file by
  the boot script (`session-commands.ts`) - never written to the environment
  raw.
- `bootEnv()` runs every value through `guardEnv()` before it reaches the
  daemon, so a control character in anything else (a branch, a repository
  name, a typed command) fails here, in a sentence that says which variable,
  instead of surfacing the daemon's.
- **Only a thrown `SessionRefusal` is shown on the session.** Anything else -
  a daemon rejection, a closed socket, an SSH failure - is logged
  server-side and replaced with a generic sentence (`readableFailure()` in
  `session-service.ts`), because those messages name internals and paths
  nobody asked to publish.
- An agent's `credentials` list (`packages/core/src/agent-clis.ts`) can be
  empty, and empty means "not sourced", not "broken" - it must never block a
  session or be reported as an error. A machine that already has the tool
  signed in needs none of them.

## Every word on screen goes through i18n

Polaris is read in US English and Spanish of Spain, switched live per account.
`dashboard/docs/i18n.md` is the how; these are the rules that hold for every
change:

- **No new user-visible text is a literal.** A label, heading, button, hint,
  placeholder, `aria-label`, toast, dialog, empty/error state, an action's
  reply, a notification or email, a line sent into a game, and the browser
  extension's words: all come from the catalogs, in both `en-US` and `es-ES`,
  in the same change. A file that is added or touched is added to
  `apps/web/scripts/i18n-migrated.json`, which holds it at zero findings.
- **A translation takes the room of the English.** Buttons, tabs, menus,
  headers and badges are sized by their words, and a Spanish label a few
  characters longer wraps or stretches what fit in English. Write the shorter
  natural wording; when none fits, give the layout the room (truncate with the
  full text in `title`) instead of letting it break.
  `test/i18n/lengths.test.ts` fails on a label over the budget.
- Text that reaches someone with no request around it - a notification, a job,
  a game - is translated in that person's language (`getUserLocale`), not the
  sender's.

## Full-height screens leave room for the shell's own notices

The shell can show a notice above the page - a disk warning, a denied-access
line - through `PageNotices` (`apps/web/src/components/page-notices.tsx`),
which measures what it rendered and publishes it as `--page-notice-height` on
the document root. `--notice-height` (`packages/ui/src/styles/tokens.css`) is
that plus `--connection-banner-height`, the offline strip above the whole
shell, and is `0px` when nothing is up. A screen that fills the window has to subtract that variable or a
notice pushes its bottom off a window that does not scroll.

- **`PAGE_FILL` and `PAGE_BLEED`** (`packages/ui/src/shell/app-shell.tsx`)
  already do - built on those and nothing else needed.
- **A screen that computes its own `calc(100dvh-...)` instead** does not get
  it for free: the calendar's month/year/day grids, the vault item list, the
  deploy canvas, the log viewer, and the inbox and its contacts list all keep
  their own formula and each needed `-var(--notice-height)` added to it by
  hand when this variable was introduced. A new screen built the same way
  needs the same edit, or it only overflows the day a notice happens to be on
  screen - `test/mail/page-height.test.ts` only holds `PAGE_BLEED`'s own
  string, not a screen's private formula.

## The shell scrolls its content, never the window

`AppShell` (`packages/ui/src/shell/app-shell.tsx`) is exactly the viewport
(`h-dvh overflow-hidden`); the window never scrolls. The one box that does is
`ShellMain` (`packages/ui/src/shell/shell-main.tsx`), the content area under
the header, marked with `data-shell-scroll`. It also keeps a screen's scroll
position per address across back/forward (the browser's own restore only
targets the window) and sends a scrolling key to itself when nothing has
focus (the browser only sends those to the window too).

- **Nothing may measure or scroll `window`** - no `window.scrollY`,
  `window.pageYOffset`, `useWindowVirtualizer`, `h-below-header`, or a
  `top-[calc(var(--header-height)...]` sticky offset. Ask
  `shellScroller(element)` (`@polaris/ui`) for the ancestor to measure or
  scroll against instead - it returns the closest `[data-shell-scroll]`, or
  `null` outside the shell. `test/ui/shell-scrolls-its-content.test.tsx` greps
  every app's `src` (the extension excluded - it renders outside the shell)
  for these and fails on the first hit.
- **A list virtualized against the shell** uses `useVirtualizer` with
  `getScrollElement: () => shellScroller(element)`, never
  `useWindowVirtualizer` (see `components/paged-list/virtual-table-body.tsx`).
- **A screen that owns every scrollbar in it** (`PAGE_BLEED`) stops the
  content area from scrolling too, via `[data-shell-scroll]:has(.page-bleed)`
  in `tokens.css`, kept inside `@media screen` - not `html:has(...)` alone,
  since the window was never the scroller to stop, and not applied when
  printing, which wants the content area's real height instead.

## A menu's own height still respects the screen

`DropdownMenuContent`/`DropdownMenuSubContent`
(`packages/ui/src/components/dropdown-menu.tsx`) already caps itself at
`var(--radix-dropdown-menu-content-available-height)`, the room Radix measured
beside its trigger. A caller that sets its own `max-h-72`/`max-h-80`/... on
the menu replaces that cap instead of narrowing it - Tailwind's class merge
keeps only the last `max-h-*` - so a menu opened low on the screen (Polar's
model list from its composer, say) ran past the bottom edge with no way to
scroll to its last options.

- **A caller that wants a shorter menu takes the smaller of its height and
  the measured one**, never a bare `max-h-*`:
  `max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))]`.
- `test/ui/menu-height-cap.test.ts` scans every `DropdownMenuContent`,
  `DropdownMenuSubContent` and `ContextMenuContent` under `apps/` and
  `packages/` for a `max-h-*` class that does not mention
  `available-height`, and fails on the first one it finds - a new menu with
  its own cap needs the `min(...)` form from the start.

## A title shows Polaris's own tooltip, not the browser's

A `title` attribute still carries the text, but nothing draws it on hover or
focus by itself: `listenForTitles`/`TitleTooltips`
(`packages/ui/src/lib/title-tooltips.ts`,
`packages/ui/src/components/title-tooltips.tsx`) moves it to
`data-polaris-title` the first time the pointer rests or the keyboard focuses
the element, and draws Polaris's own box instead - the browser's gray one is
unstyled in Electron and does not match the theme anywhere.

- **A moved title only shows when it adds something.** `needsTooltip` (same
  file) compares it against the element's own rendered text and, when they
  match, shows the box only once that text is actually cut off - in the
  element, in one of its boxes, or in a wrapper that holds nothing else -
  measured fresh on every hover or focus so a resize is taken into account.
  A title that says more than the visible text, or names an icon with no
  visible text of its own, always shows.
- **Nothing shares this across apps**, because the apps that need it do not
  share a root layout: the web app's `app/layout.tsx`, the public site's
  `SiteShell`, each of the extension's four entrypoints (styled from
  `popup/style.css`'s `.polaris-tooltip`, since those pages have no Tailwind)
  and the desktop launcher (`clients/desktop/src/renderer/launcher.tsx`) each
  mount it on their own. An installable app under `dashboard/apps/*` (Arcade,
  Calendar, CRM, ...) inherits it for free through the web app's layout; a new
  standalone surface - another desktop window
  (`clients/desktop/src/renderer/*.html`), a kiosk, a future mobile web view -
  does not, and needs its own call to `listenForTitles` (or `<TitleTooltips
/>` where Tailwind is loaded) before a `title` on it shows anything on
  hover.
- No test greps for a missing one, the way `shell-scrolls-its-content.test.ts`
  does for the window-scroll rule: a surface that forgets this still works,
  it just falls back to the browser's (or, in Electron, the system's) own
  unstyled box.

## A loading region draws its shape, not a spinner

A loading branch that is only a centered `Loader2` says nothing about what is
coming and makes the region jump once it does. `RowSkeletons`
(`apps/web/src/components/row-skeletons.tsx`) is the shared placeholder for a
list of rows waiting on data; reach for it, or compose `Skeleton` from
`@polaris/ui` directly, instead of a bare spinner - the chrome around the
region still renders at once, only the data-shaped area gets the placeholder.
A single picture's own equivalent is `ReservedImage`
(`apps/web/src/components/reserved-image.tsx`): it reserves the picture's own
aspect ratio once a size is known (the caller's box otherwise), pulses while it
loads, and leaves the frame in place with its exported `ImageFailedMark`
instead of the browser's broken-image icon when it cannot be fetched - used by
chat's link cards and meeting attachments. `KeepableImage`
(`chat/message-list.tsx`) keeps its own `<img>`, since it also drives a
pending-send overlay and a local-copy swap, but imports the same
`ImageFailedMark` so a sent picture that failed to load reads the same way.

- A spinner next to a label (a button, a status line) is unaffected - this
  only refuses a loading branch that is a box holding a spinner and nothing
  else. A spinner with its own `aria-label`, or one laid `absolute` over
  content already on screen, is exempt too: the first is a status icon, the
  second keeps that content's shape already.
- Every skeleton placeholder region is marked `aria-busy="true"` (`RowSkeletons`
  does this itself) so the loading state is announced, not silently swapped in.
- `test/design/no-spinner-regions.test.ts` scans every app's `src` under
  `dashboard/apps/*` for this pattern (the browser extension excluded, since it
  renders outside the shell) and fails on the first lone spinner it finds - a
  new app added under `dashboard/apps/` is covered the moment it exists, no
  separate opt-in needed.

## A button row wraps, never spills

An end-aligned row of buttons (`flex justify-end gap-*`) or a spread footer
that holds buttons without `flex-wrap` keeps every button on one line: at a
narrow width, a larger text size, zoom or a longer translation the buttons run
past the dialog's edge and under whatever sits beside them. The share dialog's
Cancel/Share row and its Copy link/History group did exactly that, and the
group's own `min-w-0` let it shrink below its buttons' width on top of it
(`docs/bugs/dashboard/BUG-0380-dialog-footer-buttons-spill.md`).

- **Every row of buttons wraps.** An end-aligned row whose first child is a
  button, or a spread footer ruled off with `border-t` that opens with a
  button, a button group or a labeled switch, gets `flex-wrap`. A group of
  buttons inside such a row does not also get `min-w-0` - that lets it shrink
  under its own content instead of wrapping the row.
- `dashboard/apps/web/test/design/action-rows-wrap.test.ts` scans every app
  and package for a row or footer matching that shape without `flex-wrap`,
  and fails on the first one it finds - a new dialog footer is covered the
  moment it exists, no separate opt-in needed.

## Minecraft events

Before adding or changing a Game servers event
(`apps/game-servers/src/lib/minecraft/events/`), read
`dashboard/docs/minecraft-events.md`. The `minecraft-events` skill
(`.claude/skills/minecraft-events/`) is the procedure. Its "Lessons from real
servers" section lists the bugs that already reached players: RCON reads
cutting each other, version gates, both gamerule names, the stash order,
fall deaths at an arena's end, restarts in the middle of a run. A new kind
that skips them brings those bugs back.

## Minecraft servers

Anything that runs inside or acts on a player's Minecraft server - the
anti-cheat engine, the Polaris mod and plugin, sounds, login, scores - follows
the `minecraft-servers` skill (`.claude/skills/minecraft-servers/`). Servers
here are vanilla, plugin and modded, with mods that conflict and blocks nothing
in our tables knows: an unknown id is skipped, never fatal, and a guess about
modded content never sets back, kicks or freezes a player.

## Calls

- **A closed room is not a lost server.** The call lets its own room go on
  purpose (resting while alone, after 45 s), and the media server logs that as
  `CLIENT_REQUEST_LEAVE`. Map the client's `DisconnectReason` through
  `roomClosed()` (`chat/call-diagnosis.ts`); only a real loss may say "lost the
  call server". A notice that blames the server for something this page did is
  the bug, however the timing looks next to an update.
- **Anything a long-lived tab calls, on a timer or on a press, is a route,
  never a server action** - an update renames every action under an open tab,
  so a server-action call from a page open since before it fails, and keeps
  failing after "Try again" too, since the id it asks for no longer exists.
  The seat heartbeat (`chat/call-seat.ts`) is the model, and the account
  switcher (`lib/device-account-requests.ts`, routed through
  `api/account/device-accounts/[op]`) followed it for the same reason. A seat
  found `gone` is asked for back (`takeSeatBack`) before the call ends; only
  the server's refusal (410) of that retry ends it - no answer, a 502, or the
  seat route's own 503 while the call server or the database is away is left
  to the next heartbeat, and somebody who hangs up mid-retry is not put back.
- **An `EventSource` that gives up does not reconnect itself** - it closes for
  good on a non-stream answer, such as the edge's 502 during a roll-over, and a
  tab with a dead stream never hears the roster move, a call end, or its own
  seat being taken. Follow a long-lived stream through `followCallStream`
  (`chat/call-stream.ts`), which reopens it on a backoff until the caller says
  the call is over, rather than a bare `new EventSource`.

## A service billed per request

Dymo, VirusTotal, Criminal IP and whatever joins them are paid for per call, and
a timer in this process never stops on its own. A loop that retried a failed
lookup every thirty seconds emptied a paid plan in days
(`dashboard/docs/bugs/a-failed-lookup-was-bought-again-every-thirty-seconds.md`).

- **Every request to one goes through `whileServing`**
  (`apps/web/src/lib/integrations/provider-pause.ts`): one failure pauses the
  provider everywhere, and it holds the daily ceiling that survives a restart.
  The one exception is a key test an operator pressed.
- **A new provider** is added to `BUDGETED_PROVIDERS`, and its module to
  `apps/web/test/access/metered-gate.test.ts`, which calls every function it
  exports against a refusing service and allows one request.
- **Remember the answer, and remember the failure.** Anything that runs on a
  timer asks about what it has not asked yet, never about what failed last time.
- **Turn off an SDK's retries.** Each one is billed.
- **Read a third party's flag by comparing it**, never by typing it strictly: a
  paid answer rejected by a schema is paid for and then bought again.

## One address for this server

A server can hold two addresses on the same LAN at once - cable and Wi-Fi is
the ordinary case, and the production one does. Both are valid, one is worse,
and anything that offers every address will wander onto the worse one: a call
whose media server offered both flapped its path every two seconds, and each
switch reset the picture to its lowest quality.

- **Whatever hands out "this server's address"** - the media server's
  candidates, mDNS, a DNS bind, a link, a device callback, a port forward -
  offers only the address of the default-route interface (the lowest-metric
  default route), and follows it when it changes (`lan-address-follow`).
- Test the two-interfaces-on-one-subnet case. A degraded call is checked for
  "switched pair" in the media server's log before anything else.

## Is it an app at all

**Default: no new app.** Before proposing one, or merging, splitting or removing
one, check `docs/app-boundaries.md`: a new app needs its own primary object, its
own daily screen, its own access decision and real weight. Settings only, a
capability that produces another app's object, or something Polar answers is not
an app - the doc's table says where each goes.

## An app brings everything through its manifest

Creating or changing an app under `dashboard/apps/*`: follow
`docs/building-apps.md` (the `polaris-app` skill points at it). Every surface -
permissions, automations, MCP tools, API routes, launcher, chat, settings,
widgets, export sections, words in en-US and es-ES - is a required key in the
app's `polaris.catalog`, empty when unused; the bundler fails on a missing one.
Core (`apps/web/src`, `packages/*` except `app-host`) never names an optional
app: `test/build/app-boundaries.test.ts` fails on its id, route prefix,
permission or i18n namespace. Move the thing into the manifest; never grow the
allowlist.

## Every app is a permission

Who may open an app is managed in one place: roles, group policies and one
person's Capabilities under Management > Users. **An app or a section that
people can be given must have a permission in `PERMISSIONS`
(`packages/core/src/permissions.ts`), and its access check must read it.**
Polar shipped with an audience of its own on the Agents screen and no
permission, so it could not be given to anybody from where every other app is
given; the VPN listed `vpn.use` in Capabilities and never read it, so switching
it off did nothing.

- **An app has no audience card of its own.** No "who may use this" picker on
  the app's screen or beside the roles: roles, group policies and Capabilities
  are the only place access is decided, and an administrator always has it.
  When an app that had one moves over, what each install had saved is carried
  into roles, group policies and per-person overrides once, at startup
  (`lib/polar/access-carry.ts` for Polar, `lib/vpn/access-carry.ts` for the
  VPN), so nobody gains or loses access on the update. There is no exception
  left.
- **Limits are not access.** An app may keep per-person settings of its own
  (the VPN's servers, devices, data and expiry per person), but a row there
  grants nothing: whoever holds the permission and has no row gets the app's
  defaults, and its screen offers the row only for people who hold it.
- A new permission is also listed in every table typed over `Permission` (API
  key scopes, MCP categories, the minors presets) and labeled in both locales.
- `apps/web/test/access/app-route-guards.test.ts` fails for an app closed per
  person whose permission is missing or never read.
- A surface outside the dashboard (the browser extension, desktop, TV) offers
  an app only when the same check says yes.

## The desktop app

Electron-specific performance pitfalls (process bursts, GPU compositing, shortcut syncing, zip inflation, IPC blocking, release tagging) - see `docs/notes/desktop-app.md`.

**The Desktop workflow (`.github/workflows/desktop.yml`) starts for every
dashboard file the app is built from**, not only the directories someone
remembered to list - a dashboard package the app compiles once changed
without starting this check, and main stayed broken for everyone else's
change. `clients/desktop/test/build/workflow-paths.test.ts` asks `tsc
--listFilesOnly` for the compiler's own file list and fails, naming the
missing path, when one of those files is not covered by the workflow's
`push`/`pull_request` path filters (read with
`.github/scripts/workflow-triggers.mjs`, GitHub's own glob rules). Add a new
dashboard source the desktop build reaches by letting this test name the path
to add, not by guessing the filter by hand.

## Code sessions

A state that holds a slot needs a way out. Idle sessions (the agent finished its
turn) counted against the per-account ceiling and nothing ever ended them, and
the queue only moves when a session ends, so a new session sat on "Queued"
forever behind yesterday's conversations, its container waiting for a
`claim.env` nobody would write. Admission now stops the account's own oldest
idle sessions first (`makeRoom` in `apps/web/src/lib/agents/session-queue.ts`),
and a session that still has to wait says why, where it stands, and offers
Cancel.

A session `makeRoom` stops this way is marked `retiredAt`, never a plain
`stopped` - the one state a person's own Stop also lands on. The distinction
matters because a session somebody stopped never starts again on its own: a
webhook, a schedule, another session, or a tool call from Polar's chat all
refuse a message into it (`deliverIntoSession` in `session-deliver.ts`,
`DeliveryRefusal: "stopped"`), and only the person sending from a Polaris
screen can revive it. A session Polaris retired to free a slot has no such
person behind its stop, so the same automatic delivery is allowed to start it
again - `retiredAt` is cleared the moment it does (`reopenSessionRecord`).

## Polar's two account-level locks

Account > Security carries two switches an owner turns on for themselves -
Lockdown mode and advanced protection (now the top level of the account's
"New sign-ins" rule) - and every door onto Polar or a passkey, and every
passkey-floor operation, has to honor both. See
`docs/notes/polar-account-locks.md`.

## Session limits and the new-device rule

How many sessions an account may hold, how many devices may be in use at once,
and what a sign-in from a device the account has never used has to do - set on
Admin > Security (the instance), an organization's own Settings, and Account >
Access (the account), and stacked. The rules themselves are pure and live in
`@polaris/core` (`session-limits.ts`); the dashboard reads the three layers and
holds a session to them in `apps/web/src/lib/session-limits.ts` and
`lib/session-guard.ts`.

- **A layer can only tighten, never loosen, what the layer above it chose.**
  Stacking (`stackSessionLimits`) takes the smallest signed-in and in-use cap
  any layer set, the longest "still in use" window, and the strictest
  new-device rule (`off` < `notify` < `second-step` < `passkey` < `block`);
  what to do over the signed-in cap (ask, or end the oldest) is not a
  restriction either way, so the most specific layer that chose wins instead.
  An organization's own screen and the account's own screen both refuse a save
  that would read as looser than what is inherited
  (`looserThanInherited`/`lowersSessionLimits`).
- **Nothing set anywhere is exactly the behavior before any of this
  existed**: every field defaults to null/"no limit", `NO_SESSION_LIMITS` is a
  no-op, and a seat check costs no query at all until an administrator, an
  organization owner, or the account itself opens one of the three screens.
- **An instance administrator answers only to the instance and to their own
  account, never to an organization's layer** (`sessionLimitLayersFor`) - an
  organization they belong to cannot lock the person who runs the deployment
  out of it, so their organization layers are not even read.
- **The new-device rule never strands a sign-in with no way through**
  (`newDeviceAction` in `@polaris/core`): a step nobody can answer (no passkey
  for the `passkey` rule, no way to deliver a code for `second-step`) degrades
  to the next weaker one that can be, and `block` only ever refuses outright
  when the rule came from above the account, no other live session exists to
  approve it, and the account is not an instance administrator - otherwise it
  falls back to `passkey`/a second step. A read that fails (a corrupted layer,
  a database hiccup) is treated as "no rule", not a lockout.
- **Counting signed-in seats and in-use devices is a race**, so
  `signedInSeat` takes a per-account `pg_advisory_xact_lock` before counting
  and ending the excess, and `sessionsToEnd`/`devicesToPause` break ties by id
  so two requests racing for the same sign-in agree on which sessions they end
  or pause rather than each taking a different one. A device over the in-use
  cap is not "in use" again until it explicitly takes a seat back
  (`/oauth/devices-in-use`) - its session stays signed in throughout.
- A session held by either cap or by the new-device rule is sent to
  `/oauth/session-limit` or `/oauth/devices-in-use`
  (`apps/web/src/lib/session-seat-gate.ts`); both screens re-ask the guard
  itself before rendering, so a session the guard would hold for any other
  reason (a lock, a pending approval) is never shown one of these instead.

## A passkey or key sign-in only proves itself once

"Signed in with a passkey" is noted on the account (`UserSecurity`), not the
session, because the note is written before the session exists. Anything that
reads it has to make sure it is read by the one session it was meant for, or an
unrelated sign-in racing at the same moment could inherit somebody else's proof.

- **`takeSignInRecord`** (`packages/auth/src/sign-in-record.ts`) only honors a
  noted `"passkey"` for the session whose request proved it
  (`pendingSignInSessionId`), or a replacement session collecting it during
  session rotation, and only when that replacement asks from the same address
  the record was carried to (`carrySignInRecord`'s `pendingCarriedIp`). Every
  other session reading the note gets `null`, never the passkey it did not earn.
- **The instance-wide "requires a passkey" policy accepts more than a literal
  passkey sign-in.** `sessionMeetsKeyRequirement` (`packages/auth/src/security.ts`)
  also passes a session that a key-signed session vouched for - approving a new
  device from the short sign-in code is a `"qr-code"` sign-in, and
  `keyVouchedBy` (`apps/web/src/lib/session-guard.ts`) looks up whether the
  approving session itself opened with a key, read once right after approval
  and then kept on the new session's own row so it survives the approving
  device signing out later. **Advanced protection never calls this** - it keeps
  calling the stricter `sessionOpenedWithPasskey` through
  `advancedProtectionOwesKey`, because it asks for the key again on every
  device, vouched or not.
- **A spent backup code does not sign anything in.** `spendBackupCodeForKeyAction`
  (`apps/web/src/app/oauth/security-key/actions.ts`) only opens a
  `KEY_RECOVERY_WINDOW_MS` (15-minute) window on the session's own row
  (`keyRecoveryAt`), during which `refuseProtectedEndpoint` lets that session
  register a new passkey despite still owing one. Registering one closes the
  window for every session of the account (`closeKeyRecovery` in `auth.ts`),
  not only the one that opened it. Rate-limited per account and per address, and
  refused outright for an account enrolled in advanced protection, which treats
  a backup code the same as a phished password: not proof of the key.
- **Polaris Desktop finishes a sign-in in the system browser**, not its own
  window, because a passkey the browser's password manager holds and the
  address a passkey was registered for are both out of the app's reach. It
  follows RFC 8252 (native-app OAuth) with PKCE (RFC 7636):
  `clients/desktop/src/main/browser-sign-in.ts` keeps a verifier and sends only
  its SHA-256 challenge and a random state to `/oauth/desktop`; the browser
  mints a one-time code bound to the approving session
  (`apps/web/src/lib/desktop-sign-in.ts`, a `DesktopSignInGrant` row, 2-minute
  TTL, spent on the first attempt whether or not the verifier matches); the
  app's own window trades it at `/api/desktop/sign-in`. That route only answers
  a request carrying the app's own header with no browser `Origin` - a page
  cannot add either - so it cannot be used to sign a visitor's browser into
  somebody else's account. The new session is given the approving session's own
  sign-in method, so a passkey proved in the browser still counts as one here.

## This machine

Docker is not available on the development machine and must never be started
there. Verify against a production build (`npm run build`), the test suite, and -
where a container's behavior is what is in question - say plainly that it has not
been exercised rather than implying it has.

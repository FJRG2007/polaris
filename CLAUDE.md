# Polaris

Repo-wide constraints that change how a feature has to be built here. Style and
general engineering rules live elsewhere; this file is only the things that are
specific to this project and that are expensive to rediscover.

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
Polaris has learnt to write all of them.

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
name), 102 the desktop-gateway service's `/api/deploy/ws/desktop` (present only
while that container is healthy, so desktop sessions fall back to the 100 below
when it is not), 100 path prefixes with no host of their own (`/api/deploy/ws`, `/livekit`,
the router app's `/inform` for an access point or switch it manages natively), 60 the tailnet app paths
(`/.polaris-ts/<port>/` on the machine's ts.net name), 50 the dashboard's public hostnames and an
installed app's own custom-domain routes, 10 the compose-label catch-all.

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

## Lists grow

Anything drawn from data - servers, repositories, accounts, members - can be
thousands. Never lay such a list out as buttons, chips or tabs: use `Select` from
`@polaris/ui`, which turns into a search from 12 options and draws at most 200
rows. Query it with a `take`. A set with no sane upper bound needs a search on the
server, because a picker only searches what it was sent.

## An add dialog refuses a repeat, not just its own save

Every "add" screen that keeps a list - hosts, servers, router equipment, VPN
servers, email senders, mail-server domains, NAS shares, network-filter
devices, external analytics sites, notification destinations, and project and
signed webhooks - shares one comparison instead of each writing its own:
`listEntryKey`/`emailEntryKey`/`findListed` in `apps/web/src/lib/list-entry.ts`.
An address compares with its scheme, host case, a trailing dot or slash and the
scheme's default port ignored (`https://x/`, `x` and `http://x:80` are one
entry); its path and query keep their case, since a webhook's token lives
there. An email compares trimmed and lowercased.

- **The dialog checks the list it already holds, as the value is typed**, and
  keeps Add disabled on a match; `AlreadyListed`
  (`apps/web/src/components/already-listed.tsx`) names the existing entry with
  a "Show it" link that closes the dialog with focus on that entry's own row
  (`listedRowId` plus `useRevealListed`), never back on the Add button.
- **A list whose values the page never holds asks the server instead, while
  typing.** Notification destinations and both kinds of webhooks store their
  target encrypted, so the dialog has nothing local to compare against;
  `useServerListed` (same file) asks once typing pauses (350 ms), keyed by the
  typed value, and drops an answer that arrives for a value already changed.
  A failed ask reads as "not listed", since the save checks again regardless.
- **The server checks again on save**, because the dialog's list can be stale,
  and for notification destinations and both kinds of webhooks it is the only
  place a repeat can be caught at all - their URL is stored encrypted, so the
  page never holds it. A check the database cannot do itself (the value is
  encrypted, or the comparison is loose) reads the newest `LISTED_SCAN_LIMIT`
  (500) rows instead of every one.
- **Adding or renaming an external analytics site runs inside a transaction
  under a per-owner `pg_advisory_xact_lock`** (`analytics-service.ts`), with
  the hostname check inside that lock, so two requests racing at once cannot
  both pass.
- A new add dialog with a list of its own reuses this pair instead of writing
  another comparison; `findListed` takes the entry's own `keyOf`, so a list of
  objects - not bare strings - still compares through the same key.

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
the element, and draws Polaris's own box instead - the browser's grey one is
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

## A popup never opens under the title bar

The desktop app draws the window's minimize/maximize/close buttons over a band
at the top of the page (`windowControlsHeight()`,
`packages/ui/src/lib/title-bar.ts` - 0 in a browser and while the overlay is
off). Two different placements read it, because Radix and a hand-rolled one
measure differently:

- **A Radix popper** (`DropdownMenuContent`, `PopoverContent`,
  `SelectContent`, `ContextMenuContent`) passes its `collisionPadding` through
  `clearOfWindowControls` (`packages/ui/src/shell/window-controls.ts`), which
  adds the band to `top` so Radix flips or shifts below it on its own.
  `test/window-controls-poppers.test.tsx` greps every `.tsx` under
  `src/components` and the diagrams editor for one of these primitives and
  fails on a `Content` that opens without it.
- **Anything that computes its own top in pixels** - a tooltip
  (`placeTooltip`), a card beside its anchor (`placeCard`), a control hint
  (`placeHint`), the emoji and soundboard panels, mail's contact suggestions,
  the share dialog's suggestion list, the diagrams editor's tooltip, and the
  genoffice `AiAskPopover`s - takes a `topInset` (read at the call site with
  `windowControlsHeight()`, 0 by default) and runs its own ceiling through
  `popupCeiling(margin, topInset)` instead of a bare `margin`, so "no room
  above" accounts for the band too.
- **`popupCeiling`/`windowControlsHeight`** are exported from `@polaris/ui`,
  and from the import-free `@polaris/ui/title-bar` entry point for a vendored
  editor that does not pull in the design system: the genoffice renderers
  (`genoffice-docs`, `genoffice-markdown`, `genoffice-slides`) import it
  directly, and the diagrams editor keeps its own ambient `@polaris/ui` module
  (`polaris-ui.d.ts`) listing both.
- A new hand-placed popup follows the same shape: take `topInset` as an
  argument (default 0, so it is a no-op in a browser or in a test with no
  window to read), and pass `windowControlsHeight()` for it at the one call
  site that renders.

## A loading region draws its shape, not a spinner

A loading branch that is only a centered `Loader2` says nothing about what is
coming and makes the region jump once it does. `RowSkeletons`
(`apps/web/src/components/row-skeletons.tsx`) is the shared placeholder for a
list of rows waiting on data; reach for it, or compose `Skeleton` from
`@polaris/ui` directly, instead of a bare spinner - the chrome around the
region still renders at once, only the data-shaped area gets the placeholder.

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
(`docs/bugs/BUG-0380-dialog-footer-buttons-spill.md`).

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
- **Anything a long-lived tab calls on a timer is a route, never a server
  action** - an update renames every action under an open tab. The seat
  heartbeat (`chat/call-seat.ts`) is the model, and a 410 from it re-seats the
  tab instead of giving up.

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

Each of these cost a release to find, and none shows up in the browser, where
the same dashboard runs fine.

- **Nothing on a timer may start a process.** The game check ran `tasklist`
  every 15 s: 1.2-1.5 s of processor and ~3 s of wall time a run, for as long as
  the app was open, and the window stuttered with it. Windows now asks one
  PowerShell that stays open (`WindowsLister` in `clients/desktop/src/main/game-detect.ts`).
- **A burst of processes started in one turn stalls the whole window.**
  `execFile` creates each child synchronously, and on Windows an antivirus
  scanning every new process (or a loaded CPU) stretches that to hundreds of
  milliseconds; the launcher's listing used to start every `reg query` and
  PowerShell it needed in one `Promise.all`, holding the main process - and so
  every window, since input, resizing and IPC all go through it - for seconds.
  Run that work through `process-queue.ts`'s queue (at most N at once, two for
  the listing) so each process creation is its own turn of the event loop.
  `clients/desktop/test/main/process-queue.test.ts` is the regression test;
  `docs/bugs/BUG-0379-desktop-freezes-while-editing.md` has the measurements.
- **A window without the graphics card drops the backdrop blur, and the card
  can go away after the window opens.** Software compositing redraws a
  full-window `backdrop-filter` (every dialog's dimmed backdrop) on the CPU
  for each frame, so typing into a dialog waits on it. The main process reads
  `app.getGPUFeatureStatus().gpu_compositing` (`shared/compositing.ts`) and
  hands the state to the preload as a window argument when the window is
  made, then sends it again on every load and whenever Chromium's answer
  changes (a late `gpu-info-update`, a GPU process that died) through
  `windows.ts`'s `followSoftwareCompositing` and the `softwareCompositing`
  IPC channel - a value read only once when the window was made would have
  kept the dialog slow for the rest of that session. The preload marks the
  page root with `data-software-compositing`; `globals.css` drops
  `backdrop-filter` under that mark and keeps the dim.
  `clients/desktop/test/shared/compositing.test.ts` and
  `clients/desktop/test/preload/compositing.test.ts` cover it.
- **Reading every shortcut, or `settings.json`, in one go holds the window
  too.** `syncShortcutIcons` (`shortcut-icon.ts`) walked the Start menu, the
  Desktop and the taskbar pins with `shell.readShortcutLink` - a synchronous
  shell call - and rewrote all of them at once, worst right after an update
  when Squirrel had just written them again. It, and the launcher's own
  listing (`launcher-apps.ts` `walk`), now do one shortcut per turn of the
  event loop through `next-turn.ts`'s `eachInTurn`/`nextTurn`, a newer pass
  stopping an older one; `settings.ts` parses `settings.json` again only when
  its modification time or size changed. `clients/desktop/test/main/shortcut-icon.test.ts`
  is the regression test; `docs/bugs/BUG-0382-desktop-not-responding-during-updates.md`
  has the measurements.
- **A plugin package or toolchain archive is hundreds of megabytes, and
  `unzipSync` inflates it in one turn.** fflate's async `unzip` is no cure: it
  still inflates every entry under 512 KB inline in one turn and starts a
  worker of its own for each larger one, all at once - and a worker of ours
  cannot load fflate from inside `app.asar` (see `hang-watch.ts`), so the work
  has to stay on the main process. `unzip.ts`'s `unzipInTurns` inflates
  `UNZIP_SLICE` (16 KB) of compressed data per turn instead, and the digest
  runs through WebCrypto's thread pool rather than `createHash` on the main
  process. `clients/desktop/test/main/unzip.test.ts` checks it matches
  `unzipSync` and never inflates more than a slice a turn.
- **The clipboard history was written synchronously after every copy.** Up to
  1,000 clips of 20,000 characters each were serialized, encrypted and written
  with `writeFileSync` on each one. A burst of copies is now one write, two
  seconds after the last, written asynchronously (`launcher.ts`); a write
  still in flight is dropped once the history was turned off, and at quit the
  pending save is written at once.
- **Any IPC handler that holds the main process is now named.** `ipc-watch.ts`'s
  `watchIpc` times every handler registered on `ipcMain`; one that holds the
  thread for `IPC_SLOW_MS` (1 s) or more is written to `perf.log` as an
  `ipc-slow channel=<channel> ms=<ms>` line, next to the `main-stuck` lines
  `hang-watch.ts` already writes. Only the synchronous part is timed - the
  part that freezes the window - so an async handler waiting on the network
  or disk does not trip it. `clients/desktop/test/main/ipc-watch.test.ts`
  covers it.
- **No `ipcRenderer.sendSync`, and preloads stay small.** A preload runs before
  every load of the dashboard; the full zod build made it ~1 MB. Preloads and the
  schemas they import use `zod/mini`. `clients/desktop/test/build/page-weight.test.ts`
  fails on a preload over its ceiling or any `sendSync` in `src`.
- **Never listen on a network address.** Binding `0.0.0.0` or joining a
  multicast group is what raises Windows' "allow on private/public networks"
  prompt, again for every binary and install path. TV discovery asks with mDNS
  QU queries from a port the system picks (`clients/desktop/src/main/tv-mdns.ts`); the
  only listener left is the VPN helper on loopback.
- **A release is the pushed `desktop-v<version>` tag**, after the version bump
  is on main. Without the tag nobody gets the change.

## Code sessions

A state that holds a slot needs a way out. Idle sessions (the agent finished its
turn) counted against the per-account ceiling and nothing ever ended them, and
the queue only moves when a session ends, so a new session sat on "Queued"
forever behind yesterday's conversations, its container waiting for a
`claim.env` nobody would write. Admission now stops the account's own oldest
idle sessions first (`makeRoom` in `apps/web/src/lib/agents/session-queue.ts`),
and a session that still has to wait says why, where it stands, and offers
Cancel.

## Polar's two account-level locks

Account > Security carries two switches an owner turns on for themselves, and
every door onto Polar or a passkey has to honor both - the first commit missed
a couple of those doors, and review had to close them after.

- **Lockdown mode** (`polarLockdown` on `UserSecurity`) means nothing that
  reaches outside the account runs: no web search, no reading a page, no
  connector, no command on a server, nothing sent (mail, chat, a share link),
  no steering or starting an agent session, none of an installed app's own
  tools. A tool stays in only when `withheldUnderLockdown`
  (`apps/web/src/lib/polar/lockdown.ts`) says so - a short allowlist of writes
  that stay inside the account (notes, tasks, alarms, session labels).
  **`polarLockdownOn` has to be checked at every entry into Polar's tools, not
  only the chat route**: the chat route itself
  (`app/api/polar/chat/route.ts`), a room's `@mention` and its approved call
  (`lib/chat/polar-calls.ts`, through `lockdownSwitches`), and an agent
  session's own web calls (`app/api/agents/sessions/[id]/web/route.ts`, keyed
  off the session's starter, not the caller) each ask on their own, because
  each is its own path into the account.
- **Advanced protection** (`advancedProtectionAt` on `UserSecurity`) means
  every session has to have opened with a passkey or a security key once it is
  on: `advancedProtectionOwesKey` folds into `owesKeySignIn`
  (`packages/auth/src/auth.ts`) ahead of the instance-wide policy, and an
  emailed sign-in link is refused outright (`emailLinkSignInAllowed`). It also
  keeps a floor of `ADVANCED_PROTECTION_MIN_PASSKEYS` (2) passkeys, and
  **leaving it needs a session already opened with a passkey**, not just the
  dialog's own proof - proof only shows who is at the keyboard, not what
  unlocked this session.
- **Removing a passkey under that floor is one atomic step**,
  `removePasskeyAboveFloor` (`packages/auth/src/security.ts`, a `Serializable`
  transaction), never a count-then-delete: two removals racing over the last
  spare would otherwise both see one and both succeed. Both doors that can
  delete a passkey - the account page's own action and better-auth's
  `/passkey/delete-passkey` (`refuseProtectedEndpoint` in `auth.ts`) - call it,
  so neither can be used to go around the other's floor.
- **Turning a passkey off is held to the same floor, through the same kind of
  step**, `setPasskeyDisabled` (`packages/auth/src/security.ts`): a turned-off
  passkey signs nobody in, so only the enabled ones count toward the floor, and
  it never deletes the row - the key stays on the account so it can prove
  itself again to turn back on. `refuseDisabledPasskey` (`auth.ts`) is what
  stops a turned-off passkey from signing in. Turning one off or on is itself
  gated behind a fresh step-up proof, and a passkey being toggled is one of the
  two factors that may answer with itself (`passkey-step-up.ts`'s `only`).

## This machine

Docker is not available on the development machine and must never be started
there. Verify against a production build (`npm run build`), the test suite, and -
where a container's behaviour is what is in question - say plainly that it has not
been exercised rather than implying it has.

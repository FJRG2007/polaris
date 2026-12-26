# Device plugins

Support for a piece of hardware (the Hercules Stream 100 first) installed on one
device, the way an app is installed on a host - except that it belongs to the
device, works with any host, signed out, and offline once installed.

Technique: a Stream Deck SDK style manifest (one id, an entry per OS, a minimum
app version), VS Code style lazy activation and out-of-process hosting (each
plugin in its own Electron utility process), and a signed index in the manner
of Tauri's updater (Ed25519 over the exact bytes, public key in the app).

## Pieces

| Piece                                                                                                                                                                                                                                           | Where                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Manifest, catalog, settings schema (zod 3 and 4)                                                                                                                                                                                                | `dashboard/packages/core/src/device-plugins.ts`                                                                                  |
| Catalog fetch, signature, stale-while-revalidate cache                                                                                                                                                                                          | `clients/desktop/src/main/plugins/catalog.ts`, `signature.ts`                                                                    |
| Install, update, disable, uninstall, settings files                                                                                                                                                                                             | `clients/desktop/src/main/plugins/packages.ts`                                                                                   |
| One process per plugin, restart with backoff, permission gate                                                                                                                                                                                   | `clients/desktop/src/main/plugins/supervisor.ts`, `clients/desktop/src/shared/plugin-protocol.ts`                                |
| USB presence (plug events, no polling)                                                                                                                                                                                                          | `clients/desktop/src/main/plugins/presence.ts`, `crates/polaris-core-usb`                                                        |
| Electron wiring and the page bridge `window.polarisDesktop.plugins`                                                                                                                                                                             | `clients/desktop/src/main/plugins/electron.ts`                                                                                   |
| Build, sign, publish                                                                                                                                                                                                                            | `clients/device-plugins/scripts/publish.mjs`, `version-guard.mjs`, `json.mjs`, `.github/workflows/device-plugins.yml`            |
| Listed beside the apps, marked Plugin, with an All / Apps / Plugins switch: the dashboard Marketplace (installs in the desktop app, offers the app in a browser) and the public site (a page per plugin, read from the manifests at build time) | `apps/web/src/app/(app)/apps/marketplace/marketplace-view.tsx` (`PluginsShelf`), `dashboard/apps/site/src/views/plugin-page.tsx` |

## Trust

- The catalog is `catalog.json` + `catalog.json.sig` on the repository's
  `device-plugins` release. CI signs it with the Ed25519 key in the
  `DEVICE_ADDONS_SIGNING_KEY` secret (key id `addons-2026-11`); the app trusts
  the public keys in `TRUSTED_KEYS`. A new key ships in a desktop release
  before the catalog moves to it.
- A catalog is never replaced by one issued earlier than the one held, so a
  withdrawn package cannot be brought back by replaying an old catalog.
- A package is downloaded only on install, must be exactly the size and SHA-256
  the catalog names, may not hold a path that leaves its folder, and its own
  `manifest.json` must agree with the catalog's id, version, entries, claims and
  permissions.
- The person accepts every permission a plugin asks for before it installs.

What the permissions do and do not do: they gate what the APP does for a plugin
(`polaris.action`, `polaris.state`). A plugin's own native code runs with the
user's rights; the utility process isolates crashes, it is not an OS sandbox.
That is why only packages from the signed catalog install.

## Cost

Nothing installed: one small file read 3 s after start (and one a minute later
and every 6 hours, to see whether anything is installed), no process, no fetch.
Installed with its device unplugged: no process (sleeping), woken by the plug
event. The catalog is looked at behind the cached copy whenever the store is opened
(conditionally, with the held list's ETag; one look per 30 s burst of reads),
every hour while the app runs, at once from the store's Check for updates
(which answers whether the list was reached, so it never says "up to date"
without having looked), or, where plugs can be heard, when a claimed device is
plugged in.

USB presence is heard on Linux (sysfs + inotify). On Windows and macOS the Rust
core's Node binding lists vendor and product ids and sleeps on the operating
system's own plug notification (`crates/polaris-core-usb`, the same
`nusb` as the Stream 100 crate; nothing is opened). Where that binding is missing
or older than USB presence, devices are "not known": an installed, enabled plugin
runs as if its device were present and watches for it itself, and the "found"
notice is not offered.

## Updates

`clients/desktop/src/main/plugins/updates.ts` decides, `manager.ts` acts. With anything
installed the catalog is looked at a minute after start and every hour, a
failed look (offline, GitHub down) retried from 5 minutes, doubling up to the
hour; opening the store or plugging a claimed device in looks too.

- A newer version that fits this app goes in by itself, the way the app updates
  itself, through the same signed, hashed, manifest-checked install. The setting
  is `autoUpdate` in `installed.json`, for all and per plugin (absent: on), and
  the Device plugins page and each plugin's page switch it.
- A version asking for a permission not accepted before never goes in by
  itself: it waits, the notice and the plugin's page say what it asks for, and
  Update reads out only the new permissions.
- A plugin whose status is `busy` is not updated by itself until it says
  otherwise, unless its status `code` says another program or driver holds the
  device (`otherProgram`, `herculesApp`, `herculesDriver`): then the plugin is
  not using it and the update goes in. Update pressed by the person never waits
  on busy. An install the person asked for answers within 3 minutes
  (`INSTALL_LIMIT_MS`, reason `timeout`), shows on the card at once, and its
  start and end are written to `logs/perf.log` (`plugin-install`,
  `plugin-update`, `plugin-update-wait`).
- The version an update replaced stays on disk (`previous`); when the new one
  stops after crashing, the app goes back to it, removes the failed one and
  never puts that version in by itself again (`failed`). One earlier version is
  kept, never more.
- Each version is announced once with a desktop notice (`notified`): updated,
  waiting for your OK, available (automatic updates off, or it failed before),
  or rolled back. The notice's text is the catalog entry's `changelog` (from the
  plugin's `listing.json`), first line. Clicking it opens the plugin's page.

Every field added to `installed.json` and to the snapshot is optional, so an
older app or page reads the files and answers of a newer one and the other way
round; an app older than automatic updates shows no switch and updates nothing
by itself.

## Settings

A plugin declares its settings (`toggle`, `choice`, `range`, `action`) with
labels in every language Polaris ships (`en-US`, `es-ES`); Polaris draws them
with its own components (`Switch`, `Select`, `ControlSlider`), whose lists open
above the page and follow its theme. Values are kept per device in
`plugins/settings/<id>.json`, checked against the declaration on every read and
write.

A `range` may name a `unit` - `percent`, `seconds`, `milliseconds`, `decibels`,
`times`, `degrees` or `pixels` - and the page shows the value beside the slider
in it ("80%", "5 s", "3x"), in the reader's language. Without one the bare
number is shown. A unit Polaris does not know reads as none, and a Polaris
older than the field ignores it, so declaring one never costs an install.

Desktop 0.1.138 adds `color` (`#rrggbb`, or "" for the plugin's own, with an
optional `fallback` the page shows meanwhile) and `image` (a PNG or JPEG
`data:` URL up to 2 MB, or ""; `width` and `height` are the size the device
draws it at, and the page cuts and scales a picked file to exactly that). A
plugin using either sets `minAppVersion` to 0.1.138: catalog entries list only
the four older kinds, because an older app refuses the whole catalog over one
it does not know, and from 0.1.138 a manifest drops a setting of an unknown
kind instead. A device drawing shows the screen's look live when the plugin
declares `backgroundColor`, `backgroundImage`, `textColor` or `accentColor`
(with `backgroundFit`, `knob<n>Image`, `knobImageFit`, `labelSize`).
Stream 100 parity: `docs/devices/hercules-stream100-parity.md`.

`groups` lays them out: each is a titled section (`key`, `label`, optional
`hint`) with a `look` - `rows` (one row per setting), `dials` or `buttons`.
The `dials` and `buttons` groups are drawn together as the device: a `dials`
group's `choice` settings are its knobs' turns and its `action` settings their
presses, paired in order, and a `buttons` group's `action` settings are its lit
buttons (`device-replica.tsx`). An action from the list beside it is dragged
onto a control, a control onto another of its kind to swap them, or a control
is selected and assigned from its picker or the list, so a pointer is never
needed. A setting joins a group with `group`; those in none come first. An app
older than groups reads the same settings as one list.

Each group is a screen of its own in the plugin's rail
(`/account/plugins/<id>/settings/<group>`), beside General (the settings in
no group), Profiles, Custom actions, Import & export and Official software
where they apply, and Details (`pluginSubapp` in `lib/apps.ts`, read from the
manifest by `plugin-nav.ts`). The knobs' and the buttons' screens both draw the
device, each with its own controls selected first; a plugin with a `dials` or
`buttons` group draws the same device on General too, so every control is
reachable from the first screen. Picking a knob or a button there selects
every setting that belongs to it together - a knob's turn and press, its own
picture, off picture and name; a button and what holding it runs - instead of
one at a time. Picking the screen (when the manifest has a `screen` or `look`
group, past what a selected knob already owns) selects that group's settings
the same way, inline beside the drawing.

An `action` setting is picked from categories (`action-catalog.ts`): Polaris
calls, the device's own, the apps its own actions reach, custom actions,
Polaris pages and system commands. A plugin's own action is listed under an app
by its value, `device:<app>.<name>` - `discord`, `media` (or `spotify`),
`stream` (or `obs`, `streamlabs`) - and under the device otherwise.

An `action` setting's value can be more than one step: up to
`PLUGIN_ACTION_STEPS_MAX` (8) actions run in order, each after an optional
wait of up to `PLUGIN_ACTION_DELAY_MAX_MS` (10 s) - picked, reordered, timed
and removed the same way as one, in `action-steps-editor.tsx` on the device
replica's selected control. The value is stored compactly
(`device-plugins.ts`): nothing, the one action's id (what every file and page
from before this still writes and reads), or the list; `readActionSteps`,
`actionStepsOf` and `actionStepsValue` are what a caller reads and writes it
through, so a control with one action is unchanged on disk. Dragging another
action from the list onto a control that already runs one adds it after what
is there; holding Alt while dropping replaces the list instead. A longer or
branching sequence still needs a custom action (below; up to 50 steps, two
states) - a control's own list is for a short, fixed order, such as muting in
Discord and in Polaris with one press.

A plugin action marked `held` in the manifest (push to talk, hold to mute)
lasts while the control is held and ends when it is let go, which nothing in
a list does: it is only ever a control's sole action, so the editor and a
drop never put it beside others (`appendBlock`/`listable`, `action-steps.ts`).
Dragging an action onto a control whose list it cannot join this way leaves
the list as it was instead of throwing it away: the page says the action
can't run with the control's other actions and offers to replace them
instead, the same as holding Alt (`replicaDrop`, `device-replica.tsx`).
Desktop 0.1.202 is the first app that saves a list; an older one refuses it,
and the page says to update Polaris for desktop rather than that the save
failed (`refusesStepLists`, `device-plugins-client.ts`).

On the Hercules Stream 100 the firmware only ever names one action per
control, so a control holding more than one step is sent as one id of the
host's own (`custom:stack.<key>`, `steps.cjs`), named on the screen after its
first step and how many more follow (or just the count when that step has no
name the app gave). Its steps run in order, awaiting each one and its wait; a
step that fails is logged and shown for 15 s on the page under the drawing of
the device, and the steps after it still run. A step that is one of the
device's own actions (a media key, a page, mute all, solo, a preset) runs on
the controller as a press would (`Controller.runAction`, `Engine::run_step`);
Discord's and the streaming app's run in the plugin, and the app's through
the app. A held one in a list is refused there too, as a failed step.

A plugin may also name a `view` for what plain settings cannot draw, such as a
preview of the device's screen.

**A view shows; it never asks.** Every control is a declared setting. A select,
checkbox, slider or text box inside a frame is the browser's own - it matches
nothing around it, and the frame clips its list - so a view holds none:
`clients/desktop/test/main/plugins/view-rules.test.ts` fails on any form control or
control role in a repository plugin's view folder, and on a text missing a
language.

## Profiles

A manifest with `"profiles": true` gets profiles, the way Stream Deck and Hercules' own software keep them: several sets of the plugin's **grouped** settings (a setting with no `group` stays one for all profiles). The host does all of it; the plugin only ever receives the values of the profile in use through `start`/`settings`, so a plugin needs no code for it.

The host tells every plugin when the computer is locked or unlocked (Win+L, the macOS lock, a Linux session lock): `locked` on `start`, then `{type: "locked", on}` on each change (`clients/desktop/src/main/plugins/screen-lock.ts`). A device with a screen can stop showing what it shows; the Stream 100 shows the Polaris logo, the person's picture, or its page as before (`lockScreen`). While the computer is locked, a button that names a custom action or a launcher entry runs nothing; a call action still runs.

- **Storage.** Default is the settings file every install already has (`settings/<id>.json`), unchanged, so an install from before profiles keeps everything as Default and an older app reads and writes exactly what it did. The other profiles, their rules and a hand pick live beside it in `settings/<id>.profiles.json` (read through `readPluginProfiles`, which drops broken entries and refits values that no longer fit). Uninstalling removes both.
- **Editing.** The page's picker offers Automatic, Default and every profile. Picking one uses it by hand; the settings drawn below always change the profile in use, as Stream Deck's editor changes the profile it shows. New (the plugin's defaults), Duplicate (a copy of the profile in use), Rename and Delete use the page's own dialogs; Default cannot be renamed or deleted. Up to 16 profiles besides Default.
- **Switching.** A hand pick wins; otherwise the first rule that matches, in this order: a Polaris call, a meeting in another app (another program has the microphone), a game running (the game watcher), one of the profile's apps in front; otherwise Default. A new automatic choice must hold for 2 s before the device switches (`holdPluginProfile`), so a moment's change does not flap; a hand pick, and going back to Automatic, switch at once. The page says the profile in use and why.
- **Signals.** The call and the games are already in memory. The microphone and the app in front are one glance at the game watcher's open PowerShell (`WindowsLister.glance`, a compiled reader: the foreground window's program and the privacy settings' `CapabilityAccessManager\ConsentStore\microphone` record, where a program with `LastUsedTimeStop` 0 is using it), every 2 s and only while some profile has such a rule; no process is started per look. Only Windows can tell those two for now: elsewhere the page shows those rules switched off with the reason.
- **Files.** Export saves the profile in use (Default included) as a `polaris-device-profile` file: its grouped values, rules and only the custom actions its controls run (`exportPluginProfile`). Import reads one back as a new profile (`importPluginProfile`): every value is refitted, a control naming an action the file lacks is left empty, a taken name gets a number, and the carried actions get new ids and arrive turned off - a press answers `disabled` until the page's Turn on (`{ kind: "enable" }`). The page offers both only when the app reports `transfer`.
- **Account.** When the app reports `sync`, the page keeps the profiles besides Default on the account (`DevicePluginProfile`, `/api/account/plugin-profiles`): it reads the computer's profiles (`sync-read`), plans a round (`planPluginProfileSync`), sends each change with the revision it was made from - refused with 409 when the account moved on - and hands back what changed elsewhere (`sync-apply`) with the marks of what was accepted (`settings/<id>.profile-sync.json`). A profile changed on both sides sends this computer's version and keeps the account's as a copy beside it; a delete travels only when the other side did not change it. A round runs when the page opens, after each change made on it, and from Sync now. Default stays on each computer.

## Status

A running plugin reports how its device is (`state`), with an English sentence
(`detail`) and a name for it (`code`). The page says it in the reader's language:

1. the plugin's own `statusTexts[code]` (`en-US`, `es-ES`, ...), from the installed
   version's manifest, then the catalog's newer one;
2. Polaris's sentence for a code any plugin may use (`otherProgram`, `noAccess`,
   `unsupported`, `stopped`, `unplugged`, `noControls`), with the plugin's name in it;
3. the plugin's `detail`, as it sent it.

**A plugin's words live in its package, never in the dashboard.** A sentence,
name or code of one plugin written into the dashboard means a release of that
plugin changes the dashboard too, which publishes a web image and offers every
deployment a Polaris update for a plugin change.
`dashboard/apps/web/test/updates/plugin-free-dashboard.test.ts` fails on any
repository plugin's id, name, device or status code in the dashboard's sources,
messages or packages. A desktop app older than `statusTexts` drops them, so the
plugin's English `detail` shows there until it updates.

The same holds for another app's settings a plugin can bring in (its maker's
own app, say): the manifest's `importSource` names it (`label`), says which
files the picker takes (`accept`, such as `.ini`) and where that app keeps
its file (`path`, shown to the reader). The settings page renders "Import from
<label>" from it and hands any file that is not a Polaris settings file to the
desktop app (`official` request `parse`), where the plugin's own reader
decides; the page never parses or recognizes another app's format.

## Views

A view is a page in the package (`manifest.view`, e.g. `view/index.html`). The
desktop app serves the folder holding it as `polaris-plugin://<id>/`
(`clients/desktop/src/main/plugins/view.ts`): only files of that folder, only web file
types, under a policy that loads nothing from elsewhere and reaches no network.
The plugin's page in Settings frames it with `sandbox="allow-scripts"` (no same
origin) and speaks `postMessage` (`apps/web/src/lib/device-plugin-view.ts`):

- the view sends `{type: "ready"}`, and gets `{type: "hello", locale, theme, tokens}`
  (the page's design tokens, e.g. `--background`, `--primary`, `--radius`); the same
  message comes again whenever the theme, a token or the language changes while the
  view is open, so a view redraws on every `hello`, not only the first;
- `{type: "settings", values}` comes after ready and whenever the plugin's settings change
  outside the view (the list above it, another window);
- `{type: "resize", height}` sets the frame's height (120 to 1600 px). The frame
  has no edge and no scrollbar of its own, so a view reports the height of what
  it draws (its root element's box, never `document.scrollHeight`, which is at
  least the frame's and can never shrink), uses the page's `--background` and no
  padding of its own, and reads as part of the page;
- `{type: "call", id, method, params}` gets `{type: "reply", id, ok, value | error}`.
  The methods are the process's own (`settings.get`, `polaris.state`,
  `polaris.action`, judged against the granted permissions) and `settings.set`
  (`{key, value}`, checked against the declared settings), which only a view has;
  so is `driver.look`, the state of the device's own driver and why its last
  change did not go through, which the app answers per plugin (`null` for one
  with no driver of its own). The setup itself is a requirement (below), not a
  setting.

The Hercules Stream 100 view (`hercules-stream100/any/view/`) also carries the
program panel: the running programs from `programs.look` (searchable, a letter
badge each, a dot when one is playing) beside a zone per category (Calls,
Music, Games, Browser, System, Other) and per knob. A zone lists what counts
there automatically, what was added by hand, and what was taken out (struck
through; a click restores it). Dragging a program onto a zone puts it there;
dragging it back to the list or pressing its `x` takes it out; without a mouse,
pick a chip and press "Put here". Every change rewrites the `programs` setting
through `settings.set` in the device's own syntax (`2: Spotify`, `games+: javaw`,
`music-: Discord`, at most 16 programs a list and 200 characters), and is put
back when the app refuses it. The rules live in `programs.js`, apart from the
drawing, so they are tested (`clients/desktop/test/main/plugins/hercules-programs.test.ts`).
The Games zone points to Account > Privacy, where a game is added to show in your status.

## Requirements and host actions

A manifest may list, per platform, what the client sets up for the plugin to
work fully (`requires`, e.g. a driver on `win32-x64`): a key and the plugin's
own words (`label`, `hint`, `missing`, `restored`). The install and update
consent lists each one beside the permissions, and the install sends the keys
it listed (`plugins.install(id, accepted, requires)`); that is the consent.
The desktop app (`plugins/requirements.ts`) sets each one up right after the
install and after an update, and puts it back by itself on start and on a USB
change when something else undid it. One the install never consented to (an
install from before the plugin needed it, or an older page that sent no keys)
is set up by itself too, on the next start or update: the system's own prompt
(Windows' UAC, Linux's password, macOS' permission) is the consent, and a
setup that goes through is kept as consented. Only one whose last setup was
declined or failed is listed in the snapshot as a host action
(`InstalledPlugin.actions`: id, label, detail), which the page draws next to
Uninstall and runs through `plugins.runAction(id, action)`; it is not asked
again by itself until the next start. Both fields are optional: an older
client drops `requires` and lists no actions.

## Ways in

The store's Installed tab, the "found" notice, a launcher row "Configure <name>"
for every installed plugin, a tray item while its device is plugged in
(`plugins/ways-in.ts`; Windows and Linux, which have the tray), and a Device
plugins page in the app's own settings that lists them and turns them on and
off offline.

## Custom actions

An `action` setting (a lit button, or a knob press on the Stream 100) can name more than a call action:
`custom:<id>` runs one of this computer's custom actions and
`launcher:<entry>` runs a launcher entry (`system:<command>` or
`page:/<path>`). Custom actions follow Stream Deck's System actions and Multi
Action: steps that open a file or folder, open a website, run a program with an
argument list, press a hotkey, run a command line (the system's shell or PowerShell), mute, deafen or leave in Discord,
type text into the program in front, run a launcher entry or a Polaris call action,
run an automation or a Polaris action, and waits between them (10 s each, 60 s in all, 50 steps). With a second list
(`off`) the action has two states and each press runs the other one (Multi
Action Switch, Hotkey Switch). Schemas: `deviceActionSchema` in
`@polaris/core/device-plugins`; host: `clients/desktop/src/main/plugins/device-actions.ts`.

Trust boundary:

- They are kept by the desktop app only, in `device-actions.json` beside the
  installed plugins, and read back through the schema every time; an entry that
  no longer fits is dropped. They are never in a plugin's settings file, and
  they are not synced to the account.
- A plugin only ever sends the opaque id. `polaris.action` accepts it through
  `pluginActionRefSchema`; the host looks the action up, so a plugin cannot
  name a program, a path or a key.
- The page edits them through the desktop (`plugins.actions`, checked with
  `deviceActionRequestSchema`), and paths come from the system's own file
  picker. The page cannot make one run unseen: the first run of a new or
  changed action shows the desktop's own message box listing every step word
  for word, and the yes is kept against a hash of the steps, so any change asks
  again (a rename does not). A run from the page goes through the same check.
- A program starts from its file with its arguments as a list, `shell: false`;
  there is no command-line text field. Websites are http(s) only and go through
  `openExternal`.
- Hotkeys are pressed on Windows through `keybd_event` in the game watcher's
  already-open PowerShell (no process per press); elsewhere a hotkey step does
  nothing and the page says so.
- Two step kinds run in Polaris rather than on the computer (`polarisStepSchema`):
  `automation` runs an automation through its Run by hand trigger
  (`automations_run`), and `action` runs one entry of the Stream Deck catalog -
  core's actions, the installed apps' manifest actions and every MCP tool that
  changes something - with its settings. The desktop sends each one to
  `POST /api/plugins/steps/run` on the window's own sign-in
  (`clients/desktop/src/main/plugins/polaris-steps.ts`); the route checks the
  step's shape, the person's permissions right now (the deck's closed scope
  list plus `automations.use`, each through `sessionCan`) and the action's own
  checks on every press (`apps/web/src/lib/deck/device-steps.ts`). The editor
  offers only what `GET /api/plugins/steps` lists for that person, and offers
  these kinds only to a desktop that says it runs them (`polarisSteps` in the
  `list` answer). A step that cannot reach Polaris, or that Polaris refuses,
  fails with one sentence - shown by Try it and in the press's notice - and the
  steps after it still run.

## Knobs on Polaris devices

A `text` setting with `"picker": "polarisDial"` holds what a knob controls,
`<action>:<field>=<id>`: a dial of the catalog (`/api/plugins/steps`, `dials`)
and one of the devices it takes. The plugin turns it with `polaris.dial`
(`{ setting, ticks, push }`), naming only its own setting: the desktop reads the
saved value and posts it to `POST /api/plugins/steps/turn` on the person's
session, which steps from the value the device holds, inside its range, and
checks permissions on every turn. Zero ticks only reads. The dials Places offers:
air conditioner temperature, TV volume, light brightness and warmth, light group
brightness and target humidity; a new dial action shows up with no plugin change.

## Publishing a plugin

`clients/device-plugins/<id>/manifest.json`, optional `listing.json` (`icon`,
`screenshots`, and what changed: `releases`, `[{ "version", "notes" }]` newest
first, or the older one-string `changelog`), and the files under `any/` and
`<platform>/` (a platform's own files laid over `any/`). `releases` is published
as it is and also as the old string (newest versions while they fit its 4,000
characters) for desktop apps that read only that; a `changelog` string past
4,000 characters stops the publish. The plugin's page lists What's new one
version per entry, splitting the old string on its `0.1.18:` markers when an
entry has no `releases` (`pluginReleases` in `@polaris/core/device-plugins`). A native module is not committed: the
workflow builds it per platform into `<platform>/` before packaging (the
`native` job). A push to main touching `clients/device-plugins/**` publishes the catalog.

Commits that change one plugin carry `Plugin: <id>` or the scope `plugins/<id>`
(`.github/CONTRIBUTING.md`): Polaris's own update list counts them as shipping
with a plugin update instead of listing them, since `releases` is where that
plugin's notes are read.

**Any change to what a package holds needs a new version.** An app compares
versions, not bytes: a package republished under a version it already holds is
never taken (0.1.4 of the Stream 100 went out twice, and the computers that had
the first one kept it). `clients/device-plugins/scripts/version-guard.mjs` fails the
workflow when a packaged file (`manifest.json`, `any/`, `<platform>/`, or a
native module's crate) changed since the commit the published catalog names
(`commit`) and the version did not.

The catalog and each package's `manifest.json` are written as ASCII JSON, every
other character as a `\uXXXX` escape (`clients/device-plugins/scripts/json.mjs`). GitHub
serves release files with no charset, and a reader that falls back to Latin-1
showed "botón" as "botÃ³n"; escaped, the bytes read the same either way.

## Names from before the rename

Plugins were called add-ons until desktop 0.1.124. Desktop apps and hosts
update on their own schedules, so both names are still honored:

| Old name                                                                  | Kept as                                                                               |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `device-addons` release                                                   | CI publishes the same signed catalog and packages there too; clients fall back to it  |
| catalog field `addons`                                                    | written beside `plugins`; read when `plugins` is absent                               |
| `window.polarisDesktop.addons`, `polarisLauncher.addons()`                | the same objects as `plugins`                                                         |
| IPC `desktop:addons-*`, `launcher:addons`                                 | answered beside the new channels                                                      |
| `polaris-addon://`                                                        | still the view address (older hosts frame only it); `polaris-plugin://` is served too |
| `/account/addons`, `/api/addons/catalog`, site `marketplace/addons/<id>/` | alias routes; the desktop still opens `/account/addons`, which every host serves      |
| `addons/` data folder, `installed.json` `addons`                          | moved and read once, saved under the new name                                         |

All of it can go once no supported desktop app or host predates 0.1.124.

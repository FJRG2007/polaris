# The Polaris browser extension

Polaris in the toolbar. Chrome and Firefox from one source, built with
[WXT](https://wxt.dev).

## The first step is connecting the browser, not opening a vault

This extension connects to your **account**. You point it at your Polaris, it
shows a short code, and you approve that code in a Polaris you are already signed
in to (`/account/extension`). What it holds afterwards is one token for that
connection, and the connection is listed on your own Sessions screen beside every
browser you are signed in on - so you can see it, see where it was last used, and
end it from there, which cuts this browser off on its next request.

Your logins are the first thing that connection is used for and not the way in: a
connected extension can be let into your vault, which is a second approval made in
the vault itself, and ending the connection closes the vault with it. An account
with no vault still has a working extension - it has nothing to fill yet.

More than one account in this browser means more than one connection: Polaris
issues and ends them per account, so each one is approved on its own and travels
with the account you switch to. Ending one says nothing about the others.

An extension that was signed in to a vault before any of this existed is asked to
connect like any other, and fills nothing until it has. Its vault is kept rather
than discarded: connecting adopts it, and it is usable again the moment the
connection is approved.

A connection answers to the same controls a browser session does. It can be tied
to the address it was last seen at, from its row or by the account's rule for
computers, and one that turns up from another address is ended. Signing out
everywhere else, closing the account or an administrator ending its sessions
ends the extension's connections too.

The routes involved are `POST /api/extension/authorize`, its `/claim`, and
`GET`/`DELETE /api/extension/session` - the last of which is what a disconnection
is answered on, with a 401 that tells this browser to drop everything it holds.

## Why it can speak to the vault at all

Polaris already answers the Bitwarden client protocol at `https://<your
polaris>/vault` - that is how the official clients work against it, and it is
documented in `dashboard/docs/vault.md`. This extension is another client of that
same surface, so it adds no server code: it is let in through
`/vault/identity/connect/authorize` and its `/claim`, reads everything from
`/vault/api/sync`, refreshes at `/vault/identity/connect/token`, and polls
`/vault/api/accounts/revision-date` to know when to sync again. Polaris pushes
nothing, so it asks while the vault is open: when you switch tabs, when a page
finishes loading, before a list is drawn, and once a minute. Each look is the
revision date alone, at most one every ten seconds, and the items come down
only when it moved - so a login you save in the dashboard is there when you go
back to the site.

Signing in is asking Polaris itself, not typing a password into this extension. A
tab opens on the dashboard, somebody who is already signed in and has their vault
open approves the request, and the vault key arrives sealed to a pair this
extension made for the exchange - the same shape as a TV app signing in to a
streaming service. The tab closes itself once you answer and puts you back on
the page you were on. Connecting the browser and letting it into the vault are
two approvals, but one detour: when the account has a vault, the connection's
tab goes straight on to the vault's. The master password is not a way in: it
only unlocks a vault that has already signed in and since locked itself. More
than one account can be signed in at once; the popup's account line switches
between them without signing out.

The cryptography is not reimplemented here either. `@polaris/vault-crypto` is the
module the Polaris web vault uses, pinned against Bitwarden's own test vectors, so
an item saved in one opens in the other by construction rather than by luck.

## Polar beside the page

The popup's Polar row, the Polaris shortcut (`Ctrl+J`, `Command+J` on a Mac;
Firefox keeps `Alt+P`, since it never hands Ctrl+J to an extension) and a
right-click entry all open the same thing: Polar in a side panel (Chromium) or
sidebar (Firefox) that frames this deployment's own `/polar/embed`, so the chat
is always the one Polaris serves and a dashboard update reaches it with no
extension release. On a tab of a Polaris this browser already knows, all three
hand over to that page's own Polar instead of opening a second copy beside it -
the same key there toggles it, counted once even though the page saw the press
too.

Right-click a selection, a link, an image or the page itself for Polar's
entries (explain, summarize, translate the selection; ask about a link, an
image, or the page). Each one puts what was clicked into Polar's composer, with
a question already typed where one applies, and sends nothing until the person
does. `src/lib/context-menu.ts` is the pure logic the worker draws the menu
from; `src/lib/polar-panel.ts` is the rest - the shortcut's routing, the panel's
messages to the embed, and the two settings below.

Settings in the popup list where Polar opens - every tab shares one panel, or
each tab gets its own - and whether each tab keeps its own conversation or they
all share one; both are read and written straight from the browser's storage
(`src/lib/polar-panel.ts`), and Firefox is always the shared panel since it has
one sidebar per window. The same screen lists this extension's shortcuts the
way the account page lists its own, read from the browser rather than the
manifest, since only Chromium's own shortcuts screen (which "Change" opens
there) or Firefox's in-place recording actually change one.

An account Polar is kept from - the way the dashboard decides it, same as any
other permission - gets none of this: no Polar row in the popup, no right-click
entries (remade the moment the answer changes), and the shortcut only opens the
panel, which says Polar is not available to this account rather than asking
anything on its behalf. A dashboard too old to say leaves Polar shown, so an
entry already there does not vanish because the server has not been updated.

## While Polar uses a tab

The bar on the tab has **Take over** and **Stop**, and Esc stops too. While you
have the tab Polar reads and does nothing there, and what you typed is kept out
of every later read. A site can be allowed once, always or never. With a site
allowed, the side panel can also point at an element of the page and read a
video's captions. Nothing is read from a private window, from Polaris itself, or
while a password or payment box is in use.

## Running it

```sh
npm run dev            # Chrome, with the extension loaded and reloading
npm run dev:firefox    # Firefox
npm run build          # unpacked build in .output/chrome-mv3
npm run zip            # a package to upload
```

Point it at your Polaris the first time it opens: type the address you use for
the dashboard. The extension then asks the browser for permission to talk to that
one origin - no host permission is declared in the manifest, because a
self-hosted server has no address known at build time and a wildcard would be
asking to read every page you open.

More than one Polaris is **Host**, in the account menu: the host in front is
ticked, pressing another puts it in front, and **Manage hosts** adds one (the same
address and permission as the first, with an optional name), renames one (a name of
your own, up to 40 characters, kept in this browser) or removes it. Each host keeps its own accounts, connection and
vault session - switching sets the one in front aside rather than signing it out
(`src/lib/servers.ts`, `bringServer` in the worker). Filling and the list inside a
page use the vault of the server in front, never several at once: every other
vault's key stays parked in memory exactly as a second account's does, and mixing
two servers' logins under one box would put a login from a server you are not
looking at onto a page.

## Where things are

```
src/lib/server.ts        which Polaris is in front, the saved list, and permission for them
src/lib/servers.ts       the servers this browser knows, and which account a switch brings back
src/lib/link.ts          the connection to the account: ask, collect, check, end
src/lib/protocol.ts      the Bitwarden protocol client: be let in, sync, refresh
src/lib/accounts.ts      more than one signed-in account, and switching between them
src/lib/matching.ts      whether an item belongs to this page, and which comes first
src/lib/lock.ts          when an open vault locks itself again
src/lib/unlock.ts        the master password, and why it did not open the vault
src/lib/save.ts          what was typed for a new login, before it is encrypted
src/lib/item.ts          the item to send back when only its password changes
src/lib/fields.ts        which box is the username, which password is which, what the form is for
src/lib/identity.ts      the identities a form is offered, and what each pick fills
src/lib/place-match.ts   which country or region option is the one an identity holds
src/lib/capture.ts       whether a submitted login is worth saving, replacing, or neither
src/lib/breach.ts        whether a password being invented is already public
src/lib/injection.ts     which granted sites the inline script may run on
src/lib/context-menu.ts  what the right-click menu offers, for the vault and for Polar
src/lib/polar-panel.ts   Polar beside the page: the shortcut's routing, panel scope, chat scope
src/lib/update.ts        whether a newer build is out, and who is going to install it
src/lib/self-update.ts   restarting into a version the install script's updater put on disk
src/lib/messages.ts      what the popup may ask the worker for, as a closed list
src/entrypoints/         background worker, popup (including its Settings) and side panel
test/                    the decisions that can do harm: what matches, and when it locks
```

The background worker owns everything that touches the network or a key, and
nothing is declared into your pages: the function that types into a form is
injected onto the tab in front of you at the moment you ask for it, and it is
handed the two strings and nothing else. A declared content script would itself
be a host permission - `<all_urls>` at install time - which is the access this
manifest is written to avoid, and a page can read anything running inside it.

## On the page itself

The popup is not the only way to use this. With "Show it here" in the popup,
Polaris also appears inside that site's own pages:

- the mark beside a login box, which offers what the vault has for the page.
  You pick a login once and it signs you in: each step is filled and its button
  pressed, and a sign-in that asks for the name on one page and the password on
  the next gets the password on its own, and the authenticator's code after it -
  whether the site loads a new page for each step or swaps the boxes in place,
- the mark beside a **new** password box, which makes one for you and fills the
  confirmation with it,
- the mark beside a one-time-code box, which types the code for the item you
  pick,
- your identities on a sign-up, profile or address form. Each row shows what
  that identity has for the box you are in - its email on an email box, its
  street on an address box - so with a home and a work identity you pick the
  address rather than the name. Picking one fills the empty boxes, replaces
  the box you opened it on, and replaces the whole name or address when that
  is where you opened it, so two addresses never end up mixed. Names are filled
  whole or in parts, middle name and both Spanish surnames included; country
  and region dropdowns are chosen in the page's language, waiting a moment for
  a region list that follows the country. Dropdowns a site draws itself without
  a real `<select>` behind them are left for you,
- a warning while you invent a password that is already in a breach corpus,
- and, when a form goes, an offer to save what was typed - or to replace the
  password on the login it belongs to.

**It is per site, and it is never automatic.** The manifest declares no host
permission, so the browser is asked for that one origin at the moment you press
the button, and only then is the script registered for it. `src/lib/injection.ts`
is the rule that decides which granted origins qualify, and it never registers on
a wildcard grant: a browser that has been given the broad optional pattern is
permission to ask, not an instruction to inject everywhere.

What that script may ask the worker for is the closed list `FROM_PAGE` in
`src/lib/messages.ts`, and the right way to read it is as what would be lost if
the isolated world it runs in ever failed. Every entry is about the page in front
of you, and the worker answers each one for the **sender's** own address rather
than for one the caller named. The whole vault, any field of any item as a string,
and everything to do with accounts are not on it.

The breach warning sends five characters of a hash to `GET
/api/polaris/pwned/<prefix>` on your own Polaris, which passes it to Have I Been
Pwned's range API and hands back the bucket. The password stays in the extension,
the prefix names one bucket in a million, and an unreachable corpus produces
silence rather than a password approved by an outage. Your Polaris rather than the
corpus directly, for the same reason the update check asks your Polaris: a second
host would be permission every install stands on permanently.

The submitted login is held in the worker's session storage until you answer,
because submitting a form usually navigates and the page that asked is gone by the
time there is anything to show. It expires on its own, it is tied to the tab that
produced it, and it goes when the vault locks.

## Saving a login

"Save a login for this page" writes into your own vault, prefilled with the site
you are on. It is encrypted in the extension and sent to `POST /vault/api/ciphers`,
the same endpoint every other client uses.

It cannot put an item into a vault you share with somebody else, and that is on
purpose rather than missing: which collection it goes in and whose key it is
encrypted under are decisions an extension should not make for you. Do that in the
Polaris screens, where moving an item re-encrypts it under that vault's key.

"New" beside a login replaces its password, and the old one moves into that item's
history. The vault has no endpoint for one field, so this re-uploads the whole item -
which is why the item that goes out is the one that came down, with the password
swapped, rather than one rebuilt from what the extension happens to read. A field
left out of that rebuild would be a field deleted from your vault by a save that
said it worked, so `src/lib/item.ts` is a module of its own with tests that assert
every field survives. If somebody changed the same item elsewhere first, the save is
refused, your copy is refreshed, and you are told - never silently overwritten.

## When it locks

An open vault locks itself after a spell of disuse, which you pick in the popup
under "Lock after". The key lives in the worker's memory and nowhere else, so on
Chrome it also goes whenever the browser recycles the service worker - but that is
not something to rely on: a Firefox background page is persistent and is never
recycled, so without a deadline of its own a vault there stayed open until the
browser closed. The deadline is what makes the two behave alike, and an alarm
enforces it whether or not you open the popup.

The longest choice is the browser session. There is no "never", because that would
mean keeping the key somewhere a restart cannot take it.

Getting back in is the master password **or** the approval again, and the locked
screen offers both. Two of the three ways a password can be refused are nothing
to do with what was typed - this browser may no longer be holding the wrapped
keys, or the extension may be too old to run the key derivation the account has
been moved to - and a password field on its own could only be read as "you have
forgotten it", which is the one thing nobody can mend. `src/lib/unlock.ts` tells
the three apart and the popup says which.

An account on Argon2id is opened through a WebAssembly build, and manifest v3
refuses to run one unless the manifest asks: the Chromium build declares
`'wasm-unsafe-eval'` for that and nothing else. Without it the master password
that opens the vault on the dashboard is refused here, so read the built
`.output/<target>/manifest.json` rather than `wxt.config.ts` after touching it.

## Keeping it up to date

Chromium installs an extension from its store and nowhere else, so an unpacked
copy is kept current the nearest real way: `scripts/install.ps1` and
`scripts/install.sh` put it in one fixed folder and leave a job of the user's own
behind - a Task Scheduler task on Windows, a launchd agent on macOS, a systemd
user timer (or a crontab line) on Linux, none of them needing administrator
rights - that runs every hour (on macOS and Linux also at sign-in; on
Windows a run missed while the machine was off happens soon after it starts, with
no console window). It asks GitHub for the newest
`extension-v*` release, downloads the Chromium package beside the live folder,
checks it against the sha256 GitHub publishes and against its own manifest, and
swaps it in with two renames. What the job runs is the install script attached to
that release, checked the same way and replaced with every update. Running the
line again replaces the job rather than adding one; `uninstall` removes both
(see the top of each script).

The extension notices by itself. An unpacked extension serves its own files from
the folder as it is now, so the worker fetching its own `manifest.json` reads the
new version while `runtime.getManifest()` still reports the running one. It
restarts into it with `runtime.reload()` once nothing would be cut short - no
vault open, no account set aside on another server, no login held or half
filled, no approval pending, no popup open (`src/lib/self-update.ts`). A
restart clears session storage, as a browser restart does, which is why an
open vault or a parked account waits: it is started on the next lock, the next
browser start, or the popup's "Start it now".

## Finding out it is out of date

An extension loaded by hand never updates itself unless something replaces its
files, and nothing in a browser will ever mention it. So the worker asks - when
the browser starts, and twice a day after that. The popup's foot always says which
version is running and, once Polaris has answered, either that it is up to date or
which version is out; a line above whichever screen is showing appears only when
the reader has something to do.

It asks **your Polaris**, not GitHub. The manifest declares no host permission,
the one origin this may reach is the one you named, and the dashboard already
makes and caches that release lookup for its own downloads page. A second host
here would be permission every install stands on, permanently, to read a version
number. The route is `GET /api/polaris/extension`, and it needs no session: a
locked vault should still be able to find out it is months behind.

What you are told depends on how this copy got here, which `management.getSelf()`
reports - the one method of that API that needs no `management` permission.
Installed from a package, the browser updates it once the store has reviewed the
new version and there is nothing for you to do. An unpacked folder the install
script's job keeps current - it writes `polaris-updater.json` into the folder -
is told the same, and is offered "Start it now" once the new files are in. Any
other copy loaded by hand is updated by hand for now: the popup links to the steps
on your own Polaris and never shows a command. A copy put there by other software
or by policy counts as the store's when the browser reports a store update address
for it - the desktop app installs it exactly that way, and the browser reports it
as `sideload` while updating it like any other - and as loaded-by-hand otherwise,
because Polaris cannot promise those are being kept current. `managedByDesktop()` in `src/lib/update.ts`
is where a future Polaris desktop app will take over; it answers no today.

The toolbar badge counts the logins saved for the tab in front. On a tab with no
count, a copy that has to be updated by hand shows an amber `!` instead; the count
wins when both apply, and the icon's tooltip names the new version either way. The
mark goes as soon as the running version catches up.

## Lifting it out of this monorepo

It depends on exactly two workspace packages - `@polaris/core` for the wire
vocabulary and URI matching, `@polaris/vault-crypto` for the cryptography - and on
nothing in `apps/web`. If the repository is ever split, publish those two and this
directory moves as it is, with its dependency versions turned from workspace links
into published ones.

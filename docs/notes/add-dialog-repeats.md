# An add dialog refuses a repeat, not just its own save

Every "add" screen that keeps a list - hosts, servers, router equipment,
router sites, router smart/simple queues, the router's own WireGuard
interfaces and peers, VPN servers, email senders, mail-server domains, NAS
shares, network-filter devices, external analytics sites, notification
destinations, task statuses, project and signed webhooks, and Drive limit
overrides - shares one comparison instead of each writing its own:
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
  router's queue editor compares a queue's name this way; its WireGuard
  dialogs compare an interface's name and listen port, and a peer's public
  key - all against the page's own list for that router, so none of them
  needs a server round trip.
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
  never a scan. A router queue's name and a WireGuard interface's name/port or
  peer key are re-read from the router itself and raise `EquipmentRefusal`
  (`"nameTaken"`, `"duplicate"` or `"addressTaken"`, `queue-service.ts` and
  `wireguard-service.ts`) - the router, not a database, is the source of truth
  a second request could have changed.
- **Adding or renaming an external analytics site runs inside a transaction
  under a per-owner `pg_advisory_xact_lock`** (`analytics-service.ts`), with
  the hostname check inside that lock, so two requests racing at once cannot
  both pass.
- A new add dialog with a list of its own reuses this pair instead of writing
  another comparison; `findListed` takes the entry's own `keyOf`, so a list of
  objects - not bare strings - still compares through the same key.

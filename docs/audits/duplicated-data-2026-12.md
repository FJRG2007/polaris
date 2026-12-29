# Duplicated stored data

Audit of `dashboard/packages/db/prisma/schema.prisma` and the JSON settings
columns for facts stored twice or stored although they can be derived. It was a
targeted pass (counter columns, `*Count` and `last*At` names, schema comments
that announce a copy, the session and account models), not a proof about all
753 models. No column was removed: a removal is a later, deliberate step, after
every installed version has stopped reading it.

## Real duplicates worth removing

| What | Where | Why it is a duplicate | Fix | Risk |
| --- | --- | --- | --- | --- |
| Browser and address of a session | `Session.userAgent` / `ipAddress` and `SessionState.userAgent` / `ip` | Same facts. `Session`'s are written once by the sign-in library; `SessionState`'s are kept current | Readers take `SessionState`, falling back to `Session` for a session never guarded; stop writing the older pair only if the library allows it | Medium: the firewall queries both addresses by index |
| Owner of a session | `SessionState.userId`, `SessionRisk.userId` | Always equal to `Session.userId` | Query through the relation | Medium: both are indexed and filtered on hot paths; a join costs more than the column |
| First company | `User.company` and `User.profileCompanies` | `company` is kept as the first entry of the list, by one writer | Read the first entry, then drop `company` | Low to medium: many readers, and the backup and export formats carry it |
| Why a session ended | `EndedSession.reason` and the `account.session.*` / `account.signin.blocked` entries in `AuditLog` | For blocked, expired and compromised ends both say the same | Keep both: `EndedSession` is keyed by token hash for the signed-out browser and is deleted after 30 days; not every reason writes an entry | Leave as is |

## Derived values stored on purpose

Each avoids a count or an aggregate on a read path. They stay; what they need is
a repair path if a write is ever missed.

| What | Derived from | Note |
| --- | --- | --- |
| `ChatMessage.replyCount`, `lastReplyAt` | The replies | Incremented beside each insert |
| `ChatChannel.lastMessageAt` | The messages | Sorts the rail |
| `MailFolder.total` / `unread`, `MailThread.messageCount` / `unreadCount` / `size` / `lastMessageAt` | The messages | List screens would otherwise aggregate per row |
| `MailContact` and `MailSubscription` counters | The messages | Also outlive deleted mail |
| `TelemetryIssue.userCount` | `TelemetryIssueUser` rows | Sortable column |
| `viewCount`, `downloadCount`, `useCount`, `runCount`, `matchCount` on shares, snippets, links, rules and workflows | Partly visit logs or runs, where those exist | The counter also enforces a limit in one conditional update, and outlives log retention |
| `MetricRollup`, `StatusDay`, `AnalyticsHeatmapCell`, `TelemetryDay` | Raw samples | Rollups: the raw rows are pruned |
| `SessionDevice.browsers` / `apps` / `countries` / `search` | Its proofs, addresses and facts | A search projection, rebuilt from them |

## Copies that are snapshots, not duplicates

The source changes or disappears and the record must keep what was true:
`SessionState.authorizedByDevice`, the `device`, `country`, `method` and
`secondFactor` recorded on the `account.signin` entry (the session row is
deleted with the session, and the recently ended list is built from the entry),
hospitality prices, tax and service terms copied onto orders and lines,
`DisposableFile.maxDownloads` (one conditional update per download), forwarded
and reported chat content, and author names on history that outlives an account.

## JSON settings blobs

`User.profileOrgIds`, `displayPrefs`, `notifyPrefs`, `mailPrefs`,
`UserSecurity.securityProfileRules` and `sessionLimits` hold choices that exist
nowhere else. The one overlap found is `profileCompanies` with `company`, above.

## Fixed now

Nothing was removed. The recently ended sessions list adds no table and no
column: it reads `AuditLog`, `EndedSession`, `Session`, `ApiKey` and
`ExtensionSession`, and adds one index.

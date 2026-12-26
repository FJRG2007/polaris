# BUG-0474: Polaris Desktop never heard of new versions while GitHub's API quota was spent

- Area: Desktop
- Status: Fixed, not yet seen in a packaged app
- Reported: 2026-12-25 (owner's PC: every update check of a day refused)
- Versions affected: every desktop release up to 0.1.211
- Where: `clients/desktop/src/main/updates.ts`, `clients/desktop/src/main/release-lookup.ts`

## Seen

`perf.log` read `app-update step=check-failed from=0.1.209 status=403` at every
check from 15:50 to 19:28. Nothing on screen said the app would not learn of a
new version.

## Cause

The check asked only GitHub's REST API, without credentials: sixty requests an
hour per public address, shared with everything behind that connection. BUG-0440
made the refusal visible in the log; nothing got around it.

## Changed

When the API does not answer (403, 429, any other status, no network), the check
reads the repository's `desktop-v` tags from the git endpoint (protocol v2
`ls-refs`), takes the newest one whose `SHA256SUMS` downloads, and reads the
sizes it needs with `HEAD`. None of that counts against the API's quota. A
refused API is left alone until `Retry-After` or `x-ratelimit-reset`, or an hour.
`perf.log` gets `step=source via=api|tags`.

Not used: `releases/latest` points at another product's release, and
`releases.atom` holds only the last ten releases of all products.

The fallback cannot see the pre-release flag; `desktop.yml` publishes none.

## The same cause elsewhere

TV install and device-app install asked the API too and failed when it refused.
Both now go through `release-lookup.ts`: the TV release by its `tv-v` tags, a
device app by the list of files its release page loads (`expanded_assets`, which
gives each file's SHA-256, since those releases carry no `SHA256SUMS`). That list
is a page, not a contract: should GitHub change it, the install fails rather than
running an unchecked file. They were the only other `api.github.com` asks in the
desktop app.

A copy already refused needs one successful check (or the installer) to reach
the version that has this fix.

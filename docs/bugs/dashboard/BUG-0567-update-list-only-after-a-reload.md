# BUG-0567: What an update carries only appeared after reloading the page

- **Area:** Updates
- **Status:** Fixed, not verified on a deployment
- **Reported:** 2027-01-01, by the owner
- **Fixed in:** this change

## Symptom

Settings > Updates offered an update, but the list of what it carries stayed
empty or said GitHub could not be reached until the page was reloaded. The list
also named changes to a device plugin, which ships in its own update.

## Cause

- The list was read with a server action. A tab opened before the last update
  holds an address the new build does not know, so every read failed.
- A read that failed was never asked again, and it replaced a list already drawn.
- The server worked out again which build was on offer. When a newer one had
  started building meanwhile, it answered with nothing for the build on screen.
- Plugin changes were only recognized under the `plugins` scope. Most are written
  under the plugin's own name.

## Fix

The list is read through a route, for the build the card shows. It is asked
again after 3, 10, 30 and 60 seconds while it is on screen, and a failed read
leaves the list that is there. A commit written only under a plugin's own scope
counts as that plugin's. This is worked out when the list is shown, so lists
already stored are corrected too.

## Tests

`test/updates/changelog-without-reload.test.tsx`, `test/updates/installed-update.test.ts`,
`test/lib/poll-routes.test.ts`, `packages/core/test/changelog.test.ts`.

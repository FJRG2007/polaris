# BUG-0252: A game server's rail appeared after its page, and its screens were listed twice

- Area: Game servers
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: on a stopped Forge 1.20.1 server, the left rail - Overview, Console, Players, Announce, Side panel, World, Security and the rest - shows up later than the page, although those options never change; the page also has a second full row of the same tabs)

## Seen

Opening a game server (`/game-servers/<id>`), the page content was drawn
first and the rail of the server's screens a moment later, on every first
visit. The same screens were also a row of tabs across the top of the page.

## Cause

- The rail is drawn by the app shell, which only knows the id from the path.
  It asked `/api/apps/installed/<id>/nav` from a client effect
  (`components/use-installed-nav.ts`) once the page was already up, so the
  server's HTML never had the server's screens. An organization's rail was
  built the same way (`use-org-nav.ts`, `/api/orgs/<slug>/nav`), so its gated
  screens were added late too.
- The tab bar was kept when the rail took over because it switched screens
  in place, keeping the panel's live reading, while a rail link navigated.

## Changed

- `dashboard/apps/web/src/components/rail-nav-seed.tsx`: the rail's answer
  comes from the server render that draws the screen - the shell's context on
  a full load, the page's own `SeedRailNav` on a client navigation (recorded
  before paint), the tab's session on a revisit. Nothing is fetched.
- `dashboard/apps/web/src/components/app-chrome.tsx`: resolves it for the
  request's path beside the rest of the frame.
- `dashboard/apps/web/src/app/(app)/apps/installed/[id]/installed-screen.tsx`
  and `.../account/organizations/[slug]/layout.tsx`: seed it from the grants
  they were drawn with.
- `dashboard/apps/web/src/lib/apps/installed-nav.ts`,
  `dashboard/apps/web/src/lib/orgs/org-nav.ts`: one resolver each, shared with
  the old routes, which stay for tabs on an older build.
- `dashboard/apps/web/src/components/app-sidebar.tsx`: inside a game server
  the rail's links switch screens in place, as the tab bar did.
- `dashboard/apps/game-servers/src/screens/installed/{minecraft,ark,fivem}-panel.tsx`:
  the tab bar is shown below `md` only, where the rail is a drawer away.

## Verified

- `test/navigation/rail-first-paint.test.tsx`: with every fetch hanging, the
  rail is in the server HTML on a full load, in the first render after the
  page's seed, and from the session on a revisit; it switches screens in
  place; an organization's gated screens are in the first paint.
- `test/navigation` (38 files), the ARK panel and game settings tests, `tsc`.
- Not seen in a real browser: no dashboard with a database can run on the
  development machine.

## If it happens again

Check whether the page response carries the rail's entries in its HTML (view
source on `/game-servers/<id>`), and whether `x-polaris-path` reaches the
shell (the middleware sets it for every non-API path).

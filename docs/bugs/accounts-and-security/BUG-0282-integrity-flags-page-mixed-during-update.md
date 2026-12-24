---
id: BUG-0282
title: Right after an update, the extension says the sign-in page's code was changed
status: fixed-watching
area: integrity
location: dashboard/packages/core/src/integrity.ts
related:
  - dashboard/apps/extension/src/lib/integrity.ts
  - dashboard/scripts/update.sh
  - dashboard/packages/core/test/integrity-checker.test.ts
  - docs/bugs/accounts-and-security/BUG-0024-integrity-flags-dynamic-route-chunks.md
  - docs/bugs/accounts-and-security/BUG-0039-integrity-flags-previous-build-after-update.md
reported: 2026-12-03
fixed: 2026-12-03
fix_commit: "fix(integrity): a page handed files of two builds during an update is not called changed"
---

## What was seen

The browser extension showed "This Polaris page was changed" on the owner's
server minutes after an update, with "Files that differ:
/_next/static/chunks/55671.8e81bbbbd6fe4fc7.js,
/_next/static/chunks/86435-2f5d8e1f6b060126.js,
/_next/static/chunks/app/oauth/login/page-6ea2286fcfb34e65.js". Nothing had
been changed. It is the third false alarm of the check, after
[BUG-0024](BUG-0024-integrity-flags-dynamic-route-chunks.md) and
[BUG-0039](BUG-0039-integrity-flags-previous-build-after-update.md).

## Cause (confirmed on the server)

- The server was updating from build `bfe7554363e68551` (commit `f32b4afddb`) to
  `e7620eb60006e733` (`f3dc9778c7`). `scripts/update.sh` starts the new
  dashboard next to the old one (`--scale web=2`) and retires the old one once
  the new one is healthy; meanwhile the edge sends `web:3000` to either.
- The edge's access log for 17:47:00-02 UTC shows one browser getting both: the
  `/admin/updates` document and its chunks from the new build, a chunk of the
  new build answered 404 and then 200 on retry, a server action answered 404
  (`POST /admin/updates`, `POST /oauth/login`) and then 303 by the old
  container, which redirected to `/oauth/login` and made the page load
  `86435-2f5d8e1f6b060126.js` and `app/oauth/login/page-6ea2286fcfb34e65.js`
  from the old build. `55671.8e81bbbbd6fe4fc7.js` was already in the service
  worker's copy from a page of the old build at 16:01.
- The three flagged files are exactly the old-build-only files that page had:
  all three are in the old build's signed manifest and none is in the new one's.
  The page named the new build, so it was judged against the new manifest, where
  they are not listed, and "not listed under a prefix the build owns" is
  reported as differing.
- The bytes are genuine. Every `.next/static` file in the old image
  (`86e3056f9efe`, `POLARIS_BUILD_SHA=f32b4af...`) and in the running new image
  (`ab8b94e0dabe`, `f3dc977...`) matches its build's signed manifest exactly
  (2228/2228 and 2234/2234, none missing, none extra). The edge applies no
  transformation to the dashboard's routes (WAF headers and forward-auth only).

Not the cause: the manifest and the image come from the same build; the edge,
compression and the service worker do not alter bytes; the checker computes the
digest the way the manifest script does.

## Fix

- The shared checker (`createIntegrityChecker`) remembers the last few builds
  each server answered `/api/version` with. When a page is "changed" only
  because of files its build does not list at all, and every one of them is
  listed with exactly that digest by one of those recent builds' signed
  manifests (from GitHub, as always), the verdict is `outdated`: the quiet
  reload notice, nothing blocked.
- A file its own build lists with other bytes, a file no recent build has, or a
  digest that matches no manifest is still **changed**.
- The extension keeps that memory in `storage.session`
  (`dashboard/apps/extension/src/lib/integrity.ts`), because its worker is
  stopped between pages and the old build has to outlive it; the desktop app's
  main process keeps it in memory.
- Shipped as extension 0.1.377 and desktop 0.1.174.

## Verified

- `dashboard/packages/core/test/integrity-checker.test.ts`: a new-build page
  holding a genuine old-build chunk is `outdated` once the server has answered
  the old build, also across a restart of the checker; the same chunk with other
  bytes, a listed file with another build's bytes, and a build the server never
  answered are still `changed`. The two new outdated cases fail against the
  checker before this change.
- `dashboard/apps/extension/test/integrity.test.ts`: the session memory reads
  back only build stamps and holds a bounded number of servers (run in CI; the
  local install of `wxt` is incomplete).

## Not verified

- The released extension on the owner's server during a real update.
- A browser whose extension never checked a page while the old build was
  running (installed or restarted mid-update) still sees the warning: nothing it
  holds vouches for the old build's files. A reload after the update finishes
  clears it.

## If it happens again

The flagged paths, and whether each is in the signed manifest of the page's
build, of the build before it, or of neither
(`gh api "repos/FJRG2007/polaris/contents/manifests/<stamp>.json?ref=integrity"`).
The edge's access log (`/var/log/traefik/access.log` in the Traefik container)
around the time shows whether two builds were answering at once.

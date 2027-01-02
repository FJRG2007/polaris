---
id: BUG-0562
title: After an update, the extension says the page's code was changed because of /analytics.js
status: fixed-watching
area: integrity
location: dashboard/packages/core/src/integrity.ts
related:
  - dashboard/packages/core/test/integrity-checker.test.ts
  - docs/bugs/accounts-and-security/BUG-0282-integrity-flags-page-mixed-during-update.md
  - docs/bugs/accounts-and-security/BUG-0421-integrity-flags-files-it-hashed-wrong.md
reported: 2027-01-01
fixed: 2027-01-01
fix_commit: "fix(integrity): a file that keeps its name across an update is not called changed"
---

## What was seen

Right after an update, "This page's code was changed", with "Files that differ:
/analytics.js". Nothing had been changed.

## Cause

- The file the server answers, the one in the repository at the installed commit
  and the digest in that build's signed manifest on GitHub are the same.
- `/analytics.js` changed between the two builds and keeps its name. A page of
  the old build that gets the new build's copy differs from its own manifest,
  and the fresh fetch of BUG-0421 confirms the new bytes.
- The allowance for two genuine builds (BUG-0282) refused every file the page's
  own build lists. That is right for files named after their contents and wrong
  for the ones with a fixed name.

The browser's own requests were not captured: the cause is read from the code
and the digests above, and the sequence is reproduced in the test.

## Fix

A listed file outside the prefixes a build owns whole counts as genuine when a
build this server answered lately lists it with exactly that digest, and the
page gets the quiet reload notice. Bytes no recent build has, and a listed file
under `/_next/static/` with other bytes, are still "changed".

## If it happens again

The flagged path, and its digest in the manifests of the page's build and of the
build the server runs.

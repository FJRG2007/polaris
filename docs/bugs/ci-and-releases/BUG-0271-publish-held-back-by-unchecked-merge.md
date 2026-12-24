# BUG-0271: Two publishes were held back by a scroll rule a merge never ran

- Area: CI
- Status: Fixed, watching
- Reported: 2026-12-03 (coordinator, reading the publish runs)

## Seen

Publish runs 46988326659 (43c6873fc7, the soundboard and MyInstants merge #1312)
and 47004643271 (940151fd) both failed on `dashboard-ci / web tests (5/8)`, so
`held-back` kept `latest` on the previous image and nobody was offered the
soundboard fix, the Android chat change (#1270) or the screen-share change
(#1317).

## Cause

#1312 was merged to main before its pull request's suite finished, to get the
fix out during a call. Its new MyInstants list
(`chat/myinstants-panel.tsx`) scrolls with `overflow-y-auto` and no
`overscroll-*` class, which `test/components/scroll-does-not-chain.test.ts`
refuses: a scrolling panel inside a dialog must not chain its scroll to the
page behind it. The local check before merging (typecheck and the related
suites) did not include that source-scanning test.

## Fix

The list carries `overscroll-contain`, like every other scrolling panel. A
static scan of the same rule over `apps/web` and `packages/ui` finds nothing
else.

## Lesson

A merge that skips the pull request's suite still has to run the
source-scanning guards (`git grep -l readFileSync -- 'dashboard/apps/web/test/**'`
and the tests that walk the source tree) before it reaches main.

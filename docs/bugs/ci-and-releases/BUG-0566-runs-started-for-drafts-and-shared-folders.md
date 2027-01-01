# BUG-0566: Most queued CI runs checked something that had not changed

- **Area:** CI
- **Status:** Fixed, watching
- **Reported:** 2027-01-01, by the owner
- **Fixed in:** this change

## Symptom

Changes waited hours for a runner. A change to the runners started real Polar
Code sessions. One draft pull request started 300 runs in 90 minutes, and 274 of
them were canceled.

## Cause

- GitHub compares a pull request's whole change with a workflow's paths, not its
  last push. A draft that touches every area started every workflow on each of
  its 21 pushes.
- Polar Code's sessions listed all of `@polaris/core`, and the extension's
  version check listed every package and crate.
- Android changes built the iPhone app on two macOS machines.
- A merge repeated on main the end-to-end runs its pull request had passed.
- The `record` job of Dashboard CI waited for a machine after every test was done.

## Fix

`docs/ci.md` has the rules and the test that holds each one.

- A draft runs Dashboard CI and the workflow guards only, until it is ready.
- The shared lists name what is really read, and a check compares them with the
  code.
- Phone and TV builds run for their own side.
- `record` runs on an own runner when there is one.

## Limits

The end-to-end runs of two pull requests merged at the same time are not repeated
on the combination. The next change in that area runs them on it.

# BUG-0154: A change the browser extension ships reached main without an extension version bump

- Area: CI
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: "Extension version check / bumped (push) Failing after 27s" on the main push `b38eae04ee`)

## Seen

The `Extension version check` failed on main:

```
These files change what the extension ships, but its version is still 0.1.354:
dashboard/packages/ui/src/styles/tokens.css
```

## Cause

- The list-table fix (#1216, BUG-0150) changed
  `dashboard/packages/ui/src/styles/tokens.css`. The extension bundles that
  stylesheet, so its version has to move for the change to reach it.
- #1216 was landed on main together with #1212, #1214, #1217 and #1219
  while its pull request checks were still queued (BUG-0153). The
  `Extension version check` of the pull request never ran, so the missing
  bump was only reported by the push run on main.
- The rule that branches land only with a green run was not applied to
  this check: the landing looked only at the dashboard typecheck and the
  tests the branch's own agent ran.

## Changed

- Extension 0.1.355 (`dashboard/apps/extension/package.json` and its
  lockfile entry), so the extension ships the table styles.

## Process

- Before landing a branch that touches `dashboard/packages/**`,
  `dashboard/apps/extension/**` or `crates/**`, run the extension's closure
  check (what `extension.yml` runs) or read the result of the pull
  request's `Extension version check`, even when the queue is long.

## If it happens again

- The failing job prints the files and the version. Bump the extension past
  both main and the latest `extension-v*` tag, in `package.json` and in
  `dashboard/package-lock.json`.

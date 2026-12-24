# BUG-0162: One missing macOS runner held back every desktop release

- Area: CI, desktop releases
- Status: Fixed
- Reported: 2026-11-30 (found while releasing the voice widget fix: no desktop release since 0.1.152)

## Seen

The `desktop-v0.1.153` run built Windows, Linux and macOS x64, but its macOS
arm64 build waited 1h54m and failed with "The job was not acquired by Runner of
type hosted even after multiple attempts". The release job requires the whole
build matrix to succeed, so nothing was published, for any platform. Desktop
versions 0.1.153 to 0.1.157 were never released.

## Cause

`release` ran only when `needs.build.result == 'success'`, and its feed step
exited with an error when a macOS zip was missing. GitHub's macOS runners are
capacity-constrained, so a Mac build can fail without any code being wrong.

## Changed

- The macOS matrix entries are `optional`, with `continue-on-error`, in
  `.github/workflows/desktop.yml`: a Mac that gets no runner no longer fails
  the matrix.
- The release's feed step warns and skips an architecture with no macOS zip
  instead of failing. That Mac keeps its installed version, and its update
  check falls back to the release page, until a release carries its build.
- Windows and Linux are still required: a failure there stops the release.

## Not verified

A run where a macOS runner is actually missing; the next tag exercises the
normal path.

## Recurred: `desktop-v0.1.158`

The first fix was not enough. On `desktop-v0.1.158` the macOS arm64 build
again got no runner, and GitHub ended it `cancelled`, not `failure`.
`continue-on-error` only covers a failure, so the matrix still did not
succeed, and `release` (`needs.build.result == 'success'`) and
`windows-signpath` were skipped. Windows, Linux and macOS x64 had built.

- `release` and `windows-signpath` now run unless the build matrix was
  skipped or the run was canceled.
- A new release step requires the Windows and Linux builds, so a failure
  there still stops the release; only a missing Mac is tolerated.

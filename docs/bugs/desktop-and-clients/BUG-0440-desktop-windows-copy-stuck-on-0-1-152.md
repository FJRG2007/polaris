# BUG-0440: A Windows copy of Polaris Desktop stayed on 0.1.152 for 50 releases and ran slow

- Area: Desktop
- Status: Fixed, watching
- Reported: 2026-12-21 (a second user of the owner's instance: the app is slow, mute and unmute with the keyboard lag and glitch, Overview to Chat takes very long; the same account in a browser is fine)
- Versions affected: 0.1.152 and every copy that cannot update itself
- Where: `clients/desktop/src/main/updates.ts`, `clients/desktop/src/main/call-hotkeys.ts`, `dashboard/apps/web/src/components/desktop-stale-banner.tsx`

## Seen

The live session's user agent read `Polaris/0.1.152` while desktop 0.1.205 was out
(2026-12-20). The session's agent is refreshed on every request
(`followClientVersion`), so the app really was on 0.1.152.

## Ruled out

- The release feed. `desktop-v0.1.205` carries a `RELEASES` file with one full
  package, the package, `Polaris-Setup.exe` and `SHA256SUMS`, which is all
  Squirrel and the installer fallback read. Other Windows installs updated to
  0.1.205 through the same feed.
- The updater code of 0.1.152. It already had Squirrel plus the installer
  fallback (0.1.114); the code since then only added update-on-launch (0.1.196).
- The gap in releases: 0.1.153 to 0.1.157 were never published (BUG-0162), so
  0.1.152 was the newest for a while; that does not stop a later update.

## Cause

Not provable from here: the copy's `Squirrel-Update.log` and `perf.log` are on
his computer. The ways a single copy fails to update while others do are the
ones of BUG-0042: Squirrel's `Update.exe` missing above the app folder (a copy not
installed by `Polaris-Setup.exe`), an antivirus holding Squirrel and the
installer, or GitHub's API refusing the release list (403/429 past sixty asks an
hour from one address, which a shared office or campus address reaches). The last
left no line anywhere, so it could not be told apart from the others.

An app that is open for weeks and never restarted also stays on the version it
started with: before 0.1.196 nothing restarted it by itself.

## Changed

- The dashboard tells a Windows desktop app that is five or more releases behind
  to update, with one button that downloads the newest installer
  (`/api/polaris/desktop`, `lib/desktop-stale.ts`, `desktop-stale-banner.tsx`).
  It reads the user agent the app already sends, so it reaches 0.1.152 and every
  other old copy, which no desktop release can.
- A failed release check now writes `check-failed` with the HTTP status or the
  network error code to `perf.log`, so the next copy that does not update says why.
- The call's mute and deafen keys held system-wide ignore a repeat of the same
  control within 150 ms (`pressGate`): Windows repeats a held hotkey and each
  repeat toggled the call.

## Symptoms, by version

- Main-process stalls (a burst of `reg` and PowerShell from the launcher
  listing, shortcut icons synced all at once on every start, sync clipboard and
  settings writes, plugin archives hashed on the main thread): fixed in 0.1.199
  (#1580, BUG-0379). A busy main process is what delays a global shortcut
  reaching the call and slows every page of the window.
- A hung or crashed page freezing the window: 0.1.191.
- Shortcuts during a remote desktop session, screen-share picker freeze: 0.1.201.

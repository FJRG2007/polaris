# BUG-0210: The phone's tab bar offered Apps and Game servers instead of Chat and Mail

- Area: Shell; phone tab bar
- Status: Fixed
- Reported: 2026-12-01 (owner, iOS)

## Seen

The two app tabs at the bottom of the phone were Apps and, in the middle, Game
servers, while the owner mostly uses Chat and Mail. Somebody who uses Polaris
only to message would not find Chat there at all.

## Cause

`apps/web/src/components/phone-tabs.tsx:66` took the first two of the app
menu's order (`launcherOrder`, `apps/web/src/lib/app-launcher.ts:170`): the
grid arrangement made on a computer, then favorites, then use - with use read
from this browser only, so a phone with little history fell through to the
catalog's order (`POLARIS_APPS` in `apps/web/src/lib/apps.ts`: Drive, Vault,
Apps, Places, Tools, Game servers, ... Chat and Mail come 16th and 17th). An
account without Drive and Vault got exactly Apps and Game servers.

## Changed

The standard set by Teams and Outlook mobile: a bar the person can edit, with
a sensible default.

- `apps/web/src/components/phone-tabs.tsx`: `phoneTabApps` takes the apps
  pinned to the bar first, then real use on this phone (the decayed score,
  counted only from about two opens up, so a glance does not take a tab), then
  favorites, then `PHONE_FIRST` (Chat, Mail, Calendar, Tasks, Notes, Drive),
  then the catalog. Only apps the account can reach; the menu's grid
  arrangement no longer decides it. Everything else stays in the app menu and
  the rail.
- `PhoneTabsEditor` in the same file, opened from "Tab bar" on the account
  screen: press an app to pin it, again to unpin, an arrow to swap the two,
  "Choose for me" to go back to automatic. Applied as pressed, with rollback
  and a toast if the save fails.
- `apps/web/src/lib/app-launcher.ts`, `app-launcher-actions.ts`,
  `favorite-apps*.ts(x)`, `app-chrome.tsx`: the pins (`phoneTabs`, at most
  `MAX_PHONE_TABS` = 2) are kept on the account in the same JSON column as the
  favorites. No migration and no new setting: an account that never pins
  stores exactly what it did, and a save from an older tab keeps the pins.
- Strings in en-US and es-ES (`nav.phoneTabs.edit.*`).

## Verified

- `test/components/phone-tab-choice.test.tsx`: a new phone gets Chat and Mail
  even when the catalog lists Apps and Game servers first; a Chat-only account
  gets Chat; real use wins, one look and a three-month-old habit do not; pins
  lead and a pin the account cannot reach drops; the limit holds; the pins
  round-trip through storage and older saves; the editor pins, refuses a third
  with the reason, swaps, resets, and the bar follows.
- `test/components/phone-tabs.test.tsx`, `test/navigation/app-launcher.test.tsx`,
  `test/navigation/launcher-start-app.test.ts`, the i18n guards.

## Not verified

- Use is still counted per browser (`app-usage.ts`, kept local on purpose), so
  "most used" is this phone's use, not the account's across devices; pins are
  per account.
- Not seen on a real phone or a running deployment.

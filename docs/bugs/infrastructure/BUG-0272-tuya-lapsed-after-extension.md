# BUG-0272: Places kept saying the Tuya plan ran out after the trial was extended

- Area: Places (devices, Tuya cloud connection)
- Status: Fixed, watching
- Reported: 2026-12-03 (owner)

## Seen

A Tuya cloud connection showed "Tuya stopped the cloud project's IoT Core
subscription, so it refuses every command ... (the trial lasts about six
months, so this comes back)". The owner extended the trial in the Tuya
developer platform; Places went on showing the same notice. The extension
they were given lasted one month, not six.

## Cause

- The lapsed state is stored on the account (`PlaceDeviceAccount.status` =
  `lapsed`, `statusNote` = the sentence) by `accountFailed` and cleared only by
  `markSynced` after a whole read of the account works. The background
  coordinator (`device-watch.ts`) keeps reading a failing account at most five
  minutes apart, and the screen's Check again icon reads it too, so the stored
  state was not what held it.
- The Tuya access token was. `tuyaToken` (`integrations/tuya-api.ts`) keeps
  the token for its whole lifetime (`expire_time`, 7200 s), and nothing let go
  of it when Tuya refused a call. Every read and command after the extension
  went out on the token fetched while the plan was lapsed, for up to two hours.
  The same held for a token Tuya had already expired on its side (1010), which
  kept marking the keys refused.
- Tuya's own approval: an extension only works once Tuya approves it. Until
  then the cloud answers lapsed and the notice is correct. The old copy did not
  say so.
- The copy named a length ("about six months") Tuya does not promise: its help
  pages give one month in one place and up to six months in another.

Code mapping checked against developer.tuya.com/en/docs/iot/error-code:
28841001-28841004 and 28841101-28841104, 28841106 are plan or API
subscription lapses and were already read as lapsed. 28841105 is "Project is
not authorized to use this API" (an API service never added), which is not a
lapse and stays a refused request.

## Changed

- `dashboard/apps/places/src/lib/integrations/tuya-api.ts`: a lapsed or
  refused-keys answer forgets the held token, so the next call (background
  read, Check again, a press) asks for a fresh one. The classification is a
  pure `tuyaFailure`, which also reads Tuya's expired-plan sentence as lapsed
  under a code it does not list. `TUYA_LAPSED` names no length: the trial is
  limited, has to be extended again when it ends, and Polaris picks it up once
  Tuya approves it.
- `dashboard/apps/places/src/lib/refusal-text.ts`: the new sentence, and the
  old one kept (`TUYA_LAPSED_BEFORE`) so a note stored before still shows in
  the reader's language until the next check rewrites it.
- `dashboard/apps/places/messages/{en-US,es-ES}/places.json`: `tuyaLapsed` and
  the Tuya cloud connection note without the six months.
- `dashboard/apps/places/src/screens/devices/devices-view.tsx`: a labeled
  Check again on a lapsed or unreachable connection's notice.
- `dashboard/apps/places/src/screens/actions.ts`: the read's refusal in the
  reader's language, as the notice beside it already was.

## Verified

- `dashboard/apps/web/test/home/tuya-lapsed.test.ts`: Tuya's answers as
  fixtures; a fake cloud that keeps refusing the token fetched while lapsed
  fails both the read and the command test without the fix and passes with it.
- `test/home` and `test/i18n` suites.

## Not verified

- Against a real Tuya project: whether Tuya binds the lapse to the token was
  not observed, only guarded against. If the notice stays after the extension
  is shown as approved in their console, the next thing to look at is the
  answer Tuya gives (code and message) on the account's next read.

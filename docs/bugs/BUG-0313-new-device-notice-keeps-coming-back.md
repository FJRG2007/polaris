# BUG-0313 - "New device added" keeps coming back after "It's mine", beside the sign-in alert

- Reported: 2026-12-06 (owner: "New device added - Safari on iOS - <address> - ES can now read your encrypted chats and files. Not yours? Remove it. [It's mine] [Remove]" shows all the time, even after pressing It's mine, and Polaris already warns with the new sign-in alert)
- Area: Chat - end-to-end keys, new devices of an account
- Status: Fixed, watching (unit tests; the two-device flow with a real iPhone has not been run)

## What was seen

One iPhone of the owner, signed in to Polaris in Safari, kept being announced as a
new device: a corner notice on every other browser of the account, a security alert
on the bell, and the sign-in alert from when it signed in, all about the same phone.
"It's mine" hid the notice on the browser it was pressed on, and it came back there
and everywhere else.

## Cause

Four things, the first three Polaris's own:

1. **"It's mine" was kept in one browser.** `device-key-handover.tsx` wrote the
   request id to that browser's `localStorage` (`polaris:e2ee-added-seen:`). Every
   other browser of the account still had nothing kept and showed the notice.
2. **Every request was a new device.** The notice and the alert were per request
   (`E2eeDeviceKeyRequest`), and a request is per key: the same browser, in the same
   session, makes a new one whenever it lost its key and asks again. Each one raised
   `notifyKeyDeviceAdded` and the notice for a day, with a new request id that no
   "It's mine" had ever seen. A browser asks again in ordinary use:
   - after a key rotation, every other browser of the account holds only the old key
     (`key-rotation-client.ts`) and asks for the new one - and pressing Remove on the
     notice is itself what asks for a rotation (`sessionsEnded`), so one Remove
     brought every other device of the account back as "new";
   - after the browser's storage is cleared (point 4).
3. **A read that failed counted as no key.** `fromDevice` answers null on any error,
   so `requestKey` asked whenever the device lock store did not answer, and `offerOf`
   wrote a fresh seed - a new device id - over a handover seed it could not read.
   Safari on iOS is known to lose its IndexedDB connection after the page was in the
   background ("Connection to Indexed Database server lost. Refresh the page to try
   again.", WebKit bugs 197050 and 273827). Polaris could not observe this on the
   owner's phone; it is guarded against rather than shown to have happened.
4. **Platform: Safari clears script-written storage.** Intelligent Tracking
   Prevention deletes a site's IndexedDB and localStorage "after seven days of Safari
   use without user interaction on the site" (WebKit, "Full Third-Party Cookie
   Blocking and More", March 2020). The session cookie is set by the server and is
   not in that list, so the phone stays signed in while its device lock and handover
   seed are gone, and it rightly asks for the key again. A web app added to the home
   screen has its own storage and its own cookies: it is a separate session, and so
   a separate device, which is accurate. Polaris cannot keep that storage, but it no
   longer announces the same session twice for it.

And the duplication: the device's sign-in had raised "Your account was signed in to"
(`notifySessionOpened`), then the handover request raised "New device added to your
encrypted chats", then the notice appeared - three surfaces for one device.

## Fix

- **One notice per device on the bell.** `notifySessionOpened`,
  `notifySealedDeviceAdded` and `notifyKeyDeviceAdded` take the session and raise
  under one condition key per session (`deviceNoticeKey`, `session-events.ts`). The
  first creates the alert; the later ones rewrite that same alert in place, back to
  unread, and are not mailed or pushed again. The sign-in alert of a device that gets
  the key therefore says "New device added to your encrypted chats", with where and
  when and "Not yours? Remove it on the sessions page", and links there.
- **The corner notice only when no alert reached the bell.** `openRequest` records
  `announcedAt` on the request and `keyDeviceAnnouncedAt` on the session once the
  alert lands; `added` lists only requests not announced. The notice with Remove
  stays as the fallback for a device the account was not told of.
- **One announcement per session.** A later request of a session already announced
  is created announced and raises nothing (strict mode still says so each time,
  since each request waits for an approval). A session with no state row is read
  from its earlier requests.
- **"It's mine" on the server.** New op `handover-keep` marks the session announced
  for the whole account, so no browser shows the notice again and no later request
  of that device brings it back. The old `localStorage` entry is removed.
- **No request on a store that did not answer.** `requestKey` asks only after the
  device lock store answered a read, and `offerOf` never writes a new seed over one it
  could not read.
- **Approved in strict mode, the alert says so.** The strict alert said the device
  was waiting for approval, and nothing rewrote it once approved, so the bell kept
  saying "waiting" for a device that now reads the chats. `answer` rewrites the same
  notice to the "New device added" wording, without putting it back to unread.
- **The sealed-chat alert no longer wipes it.** A device that got the key before its
  MLS device first registered raised the sealed-chat alert on the same notice, whose
  text has no origin; `registerDevice` now stays quiet for a session its key request
  already announced.
- **A bell write that failed is not "on the bell".** `notify` reported a notice it
  could not store as sent, which would have hidden the corner notice with nothing on
  the bell; it now answers `refused` (and logs the delivery as failed), so the device
  is announced in the corner instead.

Schema: `SessionState.keyDeviceAnnouncedAt` and `E2eeDeviceKeyRequest.announcedAt`,
both nullable (`20290206000000_e2ee_key_device_announced`). Existing rows read as not
announced, so a request answered in the last day before the update can still show the
notice once; "It's mine" then holds everywhere.

## Verified

- `test/chat/e2ee/device-handover.test.ts`: a session is alerted once and never shown
  the notice when its alert landed; a second request of the same session raises
  nothing; without an alert the notice shows on every other session, and It's mine
  from one session clears it for all and for later requests; a new session is
  announced; strict mode alerts every request.
- `test/notifications/device-notice.test.ts`: the sign-in, sealed-device and key
  alerts of one session share one condition key and the later ones resurface it.
- `test/chat/e2ee/device-handover-client.test.ts`: no request while the key store
  does not answer, no new seed over an unreadable one, and It's mine goes to the
  server.
- `test/e2e/chat-e2ee/device-trust.e2e.ts` (CI, two browsers): each computer of the
  account has exactly one bell row for the phone, naming its system and opening on
  Account > Sessions; the account holds one notice naming the phone; no corner
  notice ever shows, before or after a reload; signing the phone out from Sessions
  sends its next page to the sign-in; strict says "waiting" until approved, then the
  same notice says it reads the chats.

Not run: an iPhone and a second device signing in, getting the key and pressing It's
mine for real; nor ITP's seven-day deletion.

# BUG-0307: A new device said its earlier messages were locked and asked to unlock, instead of opening them from another device

- Area: Chat (end-to-end encryption)
- Status: Fixed, not yet run on a real Android device
- Reported: 2026-12-05 (owner, Android app, after updating to main with #1355)
- Related: BUG-0296 (new devices get the key from the account's other devices), BUG-0295 (unlock in the chat)

## Seen

Opening an encrypted chat in the Android app showed "Earlier messages are locked
on this device" with Unlock. Unlock opened "Unlock earlier messages", which told
the reader to open Polaris on another device, confirm the password there, then
unlock here with it or sign in again by scanning a code. The owner's decision
(BUG-0296) is that a signed-in device reads sealed chats with nothing typed or
scanned, handed the key by any of the account's open devices.

## Cause

Two faults in what #1355 shipped, and one condition of the update itself:

1. **The line never looked at the hand-over.** `chat-key-notice.tsx` showed the
   "locked" line with Unlock whenever the key was missing, whatever this
   browser's request to the other devices was doing. The request was only
   mentioned inside the dialog, under instructions written for the password
   and QR flows. So even a hand-over that was about to land looked like a
   demand for a code.
2. **A tab out of sight never answered.** `DeviceKeyHandover.look()` returned at
   once when `document.visibilityState === "hidden"`, and the `device-key` push
   reaches only chat pages. A computer whose Polaris tab sat behind another tab,
   or in a minimized window, never handed the key over: the phone waited until
   somebody brought that tab to the front.
3. **Tabs from before the update cannot answer.** The answering code first
   shipped in #1355 (2026-12-04 22:49). Any Polaris tab open since before that
   update runs a build with no answering code at all. It takes the new build by
   itself when it goes out of sight or comes back, or when it is safe to reload
   while idle (`new-build-banner.tsx`); a tab in front with nothing touched
   stays on the old build until then, by design (no reload under somebody).

Which of 2 and 3 applied on the owner's devices cannot be read from here; 1
applied in every case.

Checked and ruled out, with the code: the WebView (`HomeActivity.java`) enables
JavaScript, DOM storage and databases and loads the instance over HTTPS, so
IndexedDB, `crypto.subtle` and `localStorage` - all the request needs - are
there; it uses no BroadcastChannel. The hand-over runs on every signed-in page
(`(app)/layout.tsx`), not only chat. With no device trust row the mode is
convenient (`effectiveTrust`).

## Fix

- In convenient mode, while the request is being sent or is open, the line says
  "Earlier messages open here by themselves once one of your other devices is
  open." with a spinner and no Unlock. When the key lands the line goes and the
  rows open (`onAccountKeyKept`). The password, passkey and recovery code are
  "Use another way". No other session signed in says "Earlier messages open here
  once you sign in on another of your devices." The "locked" line stays for
  strict mode, a refused request and a browser that could not ask.
- A holding browser looks for requests while hidden too, every minute
  (`HIDDEN_POLL_MS`), and answers in convenient mode with nobody looking.
- The dialog's texts are short and concrete in en-US and es-ES.
- Once the key is handed over and kept, the line keeps saying it is on its way
  (`kept` in `device-key-handover.tsx`) until the device has taken it and the
  rows open. Going straight back to "no request" left a moment, between the key
  being kept and the device adopting it, in which the "locked" line with Unlock
  showed.

## Verified

- `test/chat/e2ee/chat-key-notice.test.tsx`: the waiting line, no Unlock while
  asking or waiting, the other ways, no other session, strict keeps Unlock.
- `test/e2e/chat-e2ee/device-trust.e2e.ts` (CI, "Chat E2EE in two browsers"):
  the phone opens the history with nothing pressed and never shows the
  "locked" line while another computer is open; with the account's only
  computer closed it shows the waiting line, and opens the history by itself
  once the computer opens Account > Security.

The first CI run of the end-to-end cases failed on the tests, not the product:
the "never shows locked" watch read `document.body.textContent`, which holds
every translation from the page's inline payload scripts, so it was true from
the first paint; it now reads only the page's status lines. And the "no other
device open" case closed the computer before its sealed sends reached the
server (the screenshot showed an empty chat on the phone); it now waits for the
messages to be stored first, as `late-device.e2e.ts` does.

Not verified: a real Android device, and a real tab left on a build from before
#1355. Device names in the waiting line wait for #1366.

## If it comes back

Which line the phone shows (waiting, no other device, or locked), whether any of
the account's other devices has a Polaris tab open and on which build, and the
`handover-request` / `handover-pending` / `handover-answer` responses from
`/api/e2ee/keys` on both.

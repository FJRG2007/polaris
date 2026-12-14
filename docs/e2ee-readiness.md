# End-to-end encryption: readiness for default-on

Evidence for one decision: whether sealed Chat and encrypted Drive can be the
default, and mandatory. Every row names the test that covers it and what that
test last did; a row with no test says so. Nothing here was switched on.

Written 2026-12-13 against `main` at `a2073ad8828c`.

**Legend.** Verified - a test drives it and its last run passed. Unit only - a
test pins the logic against fakes or the real crypto binding, but no real
browser or device ran it. Unverified - nothing runs it.

Paths are under `dashboard/apps/web/test/` unless they start with
`dashboard/packages/`. "e2e" is the workflow "Chat E2EE in two browsers"
(`.github/workflows/chat-e2ee-e2e.yml`): a production build, a real
PostgreSQL, headless Chromium with one context per device. Its phone is a
Pixel 7 profile of Chromium with an Android user agent, which is what the
Android app renders (a webview of the same page) - it is not the Android app.

## Chat

| Area | Covered by | Last result | Status |
| --- | --- | --- | --- |
| Read and write, one-to-one | `e2e/chat-e2ee/sealed-chat.e2e.ts` 1, 4, 7a | main run 49030812654: pass | Verified |
| Server keeps ciphertext only | `e2e/chat-e2ee/lifecycle.e2e.ts` a-d (row has ciphertext, empty body); `chat/e2ee/sealed-only.test.ts` (plain write refused) | branch runs 49048460022 and 49053144962: pass | Verified |
| Same account on 2+ devices | `e2e/chat-e2ee/device-trust.e2e.ts` (computer, laptop, phone), `late-device.e2e.ts` c (two devices at once) | main run 49030812654: pass | Verified |
| Second device opening while a send is still stored | `e2e/chat-e2ee/device-trust.e2e.ts` convenient (wait that hid it removed), `lifecycle.e2e.ts` e (stream held back on purpose) | branch runs 49048460022 and 49053144962: pass | Verified (fixed here) |
| Several accounts | `e2e/chat-e2ee/sealed-chat.e2e.ts` (two accounts); `lifecycle.e2e.ts` d (three accounts, each one's message opens for the other two, and after a reload) | branch runs 49048460022 and 49053144962: pass | Verified |
| Groups | `e2e/chat-e2ee/sealed-chat.e2e.ts` 7b (every case of 7a in a group), `lifecycle.e2e.ts` d | main run 49030812654: pass | Verified |
| Sealed delivery speed against plain | `e2e/chat-e2ee/sealed-chat.e2e.ts` 1 (median sealed within 500 ms or half of plain) | main runs: pass with 243-447 ms of the ~520 ms budget used; branch run 49048460022: fail, sealed 1595 ms against plain 1041 ms, 33 ms over; branch run 49053144962: pass, 663 ms of 692 | Flaky: the margin is thin on main too |
| Web (desktop browser) | every e2e scenario | main run 49030812654: pass | Verified |
| Phone-sized web / Android webview profile | `e2e/chat-e2ee/sealed-chat.e2e.ts` 1b, `device-trust.e2e.ts`, `late-device.e2e.ts`, `receipts.e2e.ts` | main run 49030812654: pass | Verified (Chromium profile, not the app) |
| Desktop app | `clients/desktop/test/main/key-wrap.test.ts` (the device lock under the OS store) | Desktop workflow on main: pass | Unit only; the app with a sealed chat never ran in CI |
| Android app | none beyond the webview profile above | - | Unverified natively |
| iOS app | `mobile/ios/Polaris/ChatKeyStore.swift` has no test | - | Unverified; `docs/chat-e2ee-mls.md` row 13 still lists the iOS release with the native key store as missing |
| Text, emoji, long text, links, mentions, replies, reactions, edit, delete, forward, burst order | `e2e/chat-e2ee/sealed-chat.e2e.ts` 7a/7b cases | main run 49030812654: every case pass | Verified |
| Images | 7a/7b "image", "several attachments" (bytes hashed on the other side, after a reload, on a late device) | pass | Verified |
| Video | 7a/7b "video" | pass | Verified |
| Files | 7a/7b "generic file", "audio file" | pass | Verified |
| Large files | `chat/e2ee/sealed-files.test.ts`, `dashboard/packages/chat-crypto/test/file-content.test.ts` | Dashboard CI on main: pass | Unit only; browsers send files of a few KiB |
| Voice notes | 7a/7b "voice note" (recorded from Chromium's fake microphone, muted) | pass | Verified |
| WebRTC calls | `chat/call-e2ee.test.ts`, `chat/call-e2ee-session.test.ts` (key exchange, leader, rotation on join and leave, replay refused) | Dashboard CI on main: pass | Unit only; no call between two devices runs in CI (needs the media server); `docs/chat-e2ee-mls.md` says the same |
| View once | 7a/7b "view once with an image", "with a text"; `sealed-chat.e2e.ts` 6 | pass | Verified |
| Disappearing messages | `e2e/chat-e2ee/lifecycle.e2e.ts` a (timer set from the conversation's privacy, mark on both sides, expiry stored on the sealed row, still opens after a reload) | branch runs 49048460022 and 49053144962: pass | Verified. Expiry itself (24 h minimum) is the plain path: `chat/vanish/vanish-readers.test.ts` |
| Throwaway chats | no such feature in the codebase | - | Not applicable; say what it should be before it can be tested |
| Clear chat (delete for me) | `e2e/chat-e2ee/lifecycle.e2e.ts` b | branch runs 49048460022 and 49053144962: pass | Verified |
| Delete chat for everyone | `e2e/chat-e2ee/lifecycle.e2e.ts` c (gone on both, conversation carries on sealed) | branch runs 49048460022 and 49053144962: pass | Verified |
| New device joining later | `e2e/chat-e2ee/late-device.e2e.ts` a-c, 7a/7b "late device" cases, `device-trust.e2e.ts` | pass | Verified |
| Device removal | `e2e/chat-e2ee/device-trust.e2e.ts` convenient ("signing it out there cuts it off"); `chat/e2ee/retire-browser-device.test.ts` | pass | Verified |
| Key recovery | `e2e/chat-e2ee/late-device.e2e.ts` a (a phone opens history once its recovery code brought the key); `chat/e2ee/recovery-kit-client.test.ts`, `dashboard/packages/chat-crypto/test/recovery*.test.ts` | pass | Verified |
| Strict device trust (approve with a code) | `e2e/chat-e2ee/device-trust.e2e.ts` strict | pass | Verified |
| Read receipts on sealed messages | `e2e/chat-e2ee/receipts.e2e.ts` | pass | Verified |
| Account key rotation | `chat/e2ee/key-rotation.test.ts` | Dashboard CI on main: pass | Unit only |
| MLS core | `dashboard/packages/core-rs/test/{native,wasm,interop}/mls.test.ts` | rust-core and Dashboard CI on main: pass | Unit only (real binding) |

## Drive

Encrypted Drive is behind its own flag, off on every install
(`drive/e2ee/service.test.ts` "is off with the flag unset"). Milestones from
`docs/drive-e2ee-proposal.md`, "Implementation":

| Area | Covered by | Last result | Status |
| --- | --- | --- | --- |
| Upload, download, list, new folder, rename, move, delete | `drive/e2ee/tree.test.ts` (round trip of names and bytes, no name in clear, tampered blob refused) | Dashboard CI on main: pass | Unit only, over a fake database and drive; no browser runs it |
| Large files | `drive/e2ee/tree.test.ts` (4 MiB blocks, a failed block sent again, joined into one blob) | pass | Unit only |
| Streaming, seeking, thumbnails, zip | `drive/e2ee/tree.test.ts` (ranged, verified streaming through a stubbed service worker; a tampered header refused; a sealed thumbnail that opens only for its own file; a zip of a folder tree, verified and stoppable) | Dashboard CI on main: pass | Unit only, over a fake database and drive and a stubbed service worker; no browser runs it |
| Sharing to people and by link, unshare rotation | not built | - | Missing |
| Multi-device | `drive/e2ee/key-client.test.ts` "opens the same Drive key on another device of the account" (added here); the account key reaching that device is the chat handover above | local run: pass | Unit only |
| Recovery | the kit gate (`drive/e2ee/policy.test.ts`, `service.test.ts`) | pass | Unit only |
| Migration of existing files | ledger and rules built, the sweep that seals and purges is not | - | Missing |
| Search, Office, versions | not built | - | Missing |
| Agent grants | built, not wired into Polar or MCP tools | - | Missing |

## What this means for the switch

Chat: the browser flows a person uses every day are verified end to end,
including the ones added here. What stands between them and mandatory is what
no CI run reaches: a call between two devices, the native apps (iOS still
unreleased with its key store), and files larger than a few KiB through a
browser. Each is a check on real devices before the flag flips.

Drive: not ready for default-on, let alone mandatory. Streaming, thumbnails
and zip are built but unverified in a real browser; sharing, migration of
existing files, search, Office and versions are not built.

## Bug found while doing this

A device whose chat stream connected after it read a conversation never showed
a message posted in that window, until the next message arrived. The second
computer in `device-trust.e2e.ts` hit it whenever the first computer's send was
still being stored (main run 49028202871); a wait in the test hid it after.
Fixed: `subscribeSharedStream` tells subscribers when the stream reaches the
tab, and the message list, threads and forum read again then.

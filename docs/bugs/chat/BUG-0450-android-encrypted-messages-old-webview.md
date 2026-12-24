# BUG-0450: Encrypted messages did not load in the Android app

- Area: Chat; end-to-end encryption; Android app
- Status: Fixed, watching
- Reported: 2026-12-24 (owner)
- Where: `dashboard/packages/chat-crypto/src/ed25519.ts`,
  `dashboard/apps/web/src/app/(app)/chat/chat-context.tsx`

## Seen

In the Android app, encrypted messages did not load, while other messengers
worked on the same phone. Related: BUG-0232 (messages waiting on a device
without the chat key).

## Cause

Inferred from the code and the CI emulator, not observed on the phone (its
WebView version is not known):

- Signatures used WebCrypto Ed25519, which Android System WebView has only from
  Chromium 137. On an older one every sign and verify threw, so signed history
  keys and messages never opened, and nothing told the reader.
- The chat lists and live stream called `AbortSignal.any` (Chromium 116), so an
  older WebView threw before reading anything.

## Changed

- Ed25519 goes through one module that uses the platform's when it has it
  (unchanged, non-extractable keys) and `@noble/curves` when it has not
  (`docs/chat-e2ee-mls.md` has the trade-off).
- `anySignal` stands in for `AbortSignal.any`.
- A browser without WebAssembly, which nothing can stand in for, is told so
  instead of waiting.

## Verify

`chat-crypto/test/ed25519.test.ts` (RFC 8032 vectors, both paths, each
verifying the other's signatures). Not run in an Android WebView or on a phone.
If it recurs, collect the Android System WebView version (Android settings,
Apps) and what the screen says under a message.

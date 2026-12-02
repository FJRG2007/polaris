# BUG-0125: with the sealed chat pilot on, plain messages never left the outbox when the MLS binding could not load

Found 2026-11-29 by the two-browser chat test (`.github/workflows/chat-e2ee-e2e.yml`, run 46287346162), after the owner reported slow delivery and messages stuck on the clock.

## What happened

Every send asks whether the conversation seals it (`sealsSendsIn`). That question was put through this browser's MLS device, so it first loaded the MLS WebAssembly binding and opened the device - for a plain conversation too, including one nobody chose in the pilot. When the binding did not load (the run's build had none: `core-rs/mls/manifest.json` answered 404), the question threw, the outbox kept the message as "not answered yet" and retried it forever. The sender saw the clock icon; the other side saw nothing. A sealed send in the same state also waited forever instead of saying it was not sent.

Even with the binding present, the first message after a page load waited on the binding's download and compile before it could leave.

## Fix

- The sealing question is the server's to answer: `askSealing` (`lib/chat/e2ee/mls-client.ts`) asks `/api/e2ee/mls` `{ op: "group" }` directly, without a device. `MlsDevice.sealingOf` reads the same answer through the shared `sealingFrom`.
- A build with no MLS binding throws a named `MlsUnavailable` error (`mls-browser.ts`); `sealedSendFailure` treats it as refused, so a sealed message is shown as not sent instead of waiting for a binding that never comes.

## Regression test

`test/chat/e2ee/sealed-held.test.ts`, "without the MLS binding (BUG-0125)".

## Not verified

Real browsers against a build without the binding beyond the CI run named above.

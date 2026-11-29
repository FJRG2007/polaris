---
id: VULN-0057
title: An account on OPAQUE still sent its password in the clear on any failed proof
status: fixed
severity: medium
cwe: CWE-757
stride: Information Disclosure
location: dashboard/apps/web/src/lib/chat/e2ee/password-flows-client.ts
component: chat-e2ee
reachability: AUTHENTICATED
exploitability: MODERATE
confidence: 85
discovered: 2026-11-29
last_seen: 2026-11-29
fixed: 2026-11-29
fix_commit:
---

## Summary
Once an account moves onto OPAQUE, its password opens the account key that
seals its chats, and the server must never see it. But every password form
fell back to sending the typed password whenever the proof failed, and the
server still accepted it. A server that holds the OPRF key and the password
envelope only needs the clear password to open the account key, so a
compromised or malicious server could make the proof fail on purpose and be
handed what it needed.

## Root cause / data flow
`sentPassword`, `sentGatePassword` and `sentStepUpProof`
(`password-flows-client.ts`) returned the typed password from their `catch`;
the sign-in form called `signIn.email` with the password whenever
`signInWithOpaque` returned null; and `passwordOpensHashlessAccount`
(`opaque-service.ts`) accepted a clear password for an account whose hash had
been retired for OPAQUE.

## Impact
Downgrade from a zero-knowledge proof to a clear password, which exposes the
sealed chat account key to the server that received it.

## Remediation
- `passwordOpensHashlessAccount` refuses any account that has a
  `ChatAccountKey`: such an account proves its password over OPAQUE or not at
  all.
- Once the account is on OPAQUE, a failed proof sends an empty password and
  reads as a wrong one: `sentPassword` and `sentStepUpProof` always,
  `sentGatePassword` once the route has answered the start (the account is on
  OPAQUE).
- The sign-in form remembers which accounts this browser has seen on OPAQUE
  (`knownOnOpaque` in `sign-in-client.ts`: a SHA-256 of the address, the last
  20, in localStorage) and never falls back to the clear sign-in for them.

Tests: apps/web `test/chat/e2ee/opaque-password-flows.test.ts` (a hashless
account with an account key is refused; failed proofs send nothing).

## Residual exposure
In two places the browser cannot tell an honest "this account is not on
OPAQUE" from a lying server, and the typed password is still sent:
- **First sign-in on a new browser** (or one whose site data was cleared): the
  browser has never seen the account on OPAQUE, so when the OPAQUE sign-in
  does not complete, the form uses the clear sign-in. An honest server refuses
  it for an account with a key; a hostile one receives it.
- **A refused lock-screen proof**: on the idle lock and the other gate screens
  (`sentGatePassword`), the session cannot ask for its state first, so a
  `proof-start` the route refuses, or a password worker that does not start
  before it, reads as "not moved yet" and sends the typed password.

Closing both needs a signal the server cannot forge, such as an account-key
log entry the browser already trusts. Accepted until then.

## History
- 2026-11-29: found in review of the OPAQUE password flows, fixed the same
  day with the residual exposure above.

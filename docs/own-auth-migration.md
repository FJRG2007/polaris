# Own auth: migration ledger

Polaris is moving its sign-in, session and second-factor machinery from a
third-party library to its own code in `dashboard/packages/auth/src/core/`.
This file is the ledger every phase works from: one line per unit of work,
with its status. A unit is `done` only when it is proven against the golden
vectors or the differential suite, never because a similar unit worked.

## Rules for every phase

- **Zero behavior change.** Thousands of installed instances hold cookies,
  hashes, ciphertexts and table rows written by the library. Nobody may be
  signed out, asked to retype a password, or lose a second factor, a passkey,
  a remembered device, QR sign-in, an emailed link, a connected-account
  sign-in, SAML SSO, OPAQUE, a second account on the device, an approval or a
  lockdown.
- **The library is a specification, not a source.** Its installed code
  (`node_modules`, 1.7.14 for the core, passkey and SSO packages when phase 1
  was recorded, 1.7.30 when phase 2 was proven, 0.5.1 for its utilities) is read to learn exact formats and behavior; Polaris's code is
  written fresh. Nothing is copied from it.
- **Vetted primitives stay dependencies.** WebAuthn stays on
  `@simplewebauthn/*`, SAML and XML signatures on `samlify`, XChaCha20-Poly1305
  on `@noble/ciphers`. Nothing cryptographic is hand-rolled.
- **Every write format stays byte-identical by default** until a phase
  deliberately moves new writes to a newer scheme (see "Upgrade path").
- **The end state has no trace of the library**: no dependency, import,
  identifier, comment or doc line names it.

Status: `done` (proven), `pending`, `blocked(<reason>)`, `n/a(<reason>)`.

## Evidence

| What                                                                           | Where                                                            |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Golden vectors, recorded from the real library                                 | `dashboard/packages/auth/test/fixtures/own-auth/golden.json`     |
| Their generator (deleted in phase 8)                                           | `dashboard/packages/auth/test/fixtures/own-auth/generate.mjs`    |
| Byte-for-byte proof against the vectors (permanent)                            | `dashboard/packages/auth/test/core/golden.test.ts`               |
| Side-by-side with the library on generated inputs (deleted in phase 8)         | `dashboard/packages/auth/test/core/differential.test.ts`         |
| Upgrade-path proof                                                             | `dashboard/packages/auth/test/core/agility.test.ts`              |
| Session edge cases the library cannot be driven into                           | `dashboard/packages/auth/test/core/session.test.ts`              |
| Endpoint runtime side by side with the library (deleted in phase 8)            | `dashboard/packages/auth/test/core/runtime-differential.test.ts` |
| Data layer side by side with the library's Prisma adapter (deleted in phase 8) | `dashboard/packages/auth/test/core/store-differential.test.ts`   |
| One session across many requests, redirects and two tabs (permanent)           | `dashboard/packages/auth/test/core/runtime-flow.test.ts`         |
| Limiter environment switch (permanent)                                         | `dashboard/packages/auth/test/core/rate-limit.test.ts`           |
| Account endpoints side by side with the library (deleted in phase 8)           | `dashboard/packages/auth/test/core/endpoints-differential.test.ts` |
| Passkeys, QR, emailed links, accounts side by side (deleted in phase 8)  | `dashboard/packages/auth/test/core/phase5-differential.test.ts`    |
| Their races, cross-version reads and database failures (permanent)        | `dashboard/packages/auth/test/core/phase5.test.ts`                 |
| Sign-in regressions through the own endpoints and the guard (permanent)   | `dashboard/apps/web/test/auth/own-sign-in/session-regressions.test.ts` |
| Account endpoint guarantees the library cannot be driven into (permanent)      | `dashboard/packages/auth/test/core/endpoints.test.ts`            |

## Phases

| #   | Scope                                                                                                                                                                                                                     | Status                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1   | This ledger, golden vectors, differential harness, the lowest layer (cookies, signing, session read, password hash, sealing, second-factor records) - not wired in                                                        | done                                                                                                        |
| 2   | Endpoint runtime: router at `/api/auth/*`, request context (cookies, body, query, headers), before/after hook pipeline with matchers, error shape and status codes, trusted-origin check, rate limiter, Prisma data layer | done (built beside the library, not wired: it serves traffic from the phase that moves the first endpoints) |
| 3   | Core endpoints: session, sign-in/out, password, sessions, user, verification                                                                                                                                              | done (built beside the library, not wired: `core/endpoints`, proven by `endpoints-differential.test.ts`)   |
| 4   | Second factor: TOTP, sent codes, backup codes, trusted devices, lockout                                                                                                                                                   | pending                                                                                                     |
| 5   | Passkeys, QR device sign-in, emailed links, second accounts on a device                                                                                                                                                   | written, not yet proven (built beside the library, not wired)                                               |
| 6   | SAML SSO                                                                                                                                                                                                                  | pending                                                                                                     |
| 7   | Browser client (`authClient` replacement)                                                                                                                                                                                 | pending                                                                                                     |
| 8   | Removal sweep: dependencies, lockfile, temporary tests, comments, docs                                                                                                                                                    | pending                                                                                                     |

Wiring the new code in place of the library happens per phase, each behind the
differential suite for that phase, and each as its own pull request.

## Sign-in and session regressions

Every time somebody could not sign in, or was signed out because the device
looked stolen or its address changed, plus the security fixes around sign-in.
None may come back. "Holds" means the named test already runs on main against
code the swap does not touch; anything the swap can reach stays open until a
test drives it through our endpoints.

| Case | What happened | How our code could bring it back | Test | Status |
| ---- | ------------- | ------------------------------- | ---- | ------ |
| BUG-0013 | Vault lock screen never asked for the passkey in the desktop app | none: vault screen | apps/web/test/vault/passkeys/offer.test.ts | holds: code outside the replaced library, unchanged by the swap |
| BUG-0014 | A web sign-in opened the desktop app mid-flow | browser client (phase 7): where it loads after a sign-in | apps/web/test/mobile/open-in-app.test.ts | holds: code outside the replaced library, unchanged by the swap |
| BUG-0017 | One computer listed as two device groups in Sessions | session rows: `userAgent`, `ipAddress` written by our `createSession` | `core/store-differential.test.ts` (same rows) | holds: code outside the replaced library, unchanged by the swap |
| BUG-0060 | Opening the vault started the app handoff and the passkey prompt at once | none: client boot | apps/web/test/mobile/open-in-app-handoff.test.ts | holds: code outside the replaced library, unchanged by the swap |
| BUG-0084 | Extension vault approval opened the desktop app | none: approval screens | apps/web/test/mobile/open-in-app.test.ts | holds: code outside the replaced library, unchanged by the swap |
| BUG-0098 | QR on the sign-in screen stayed a skeleton | device codes (phase 5): error shape and rate limit of `/device/*` | `core/phase5-differential.test.ts` (QR errors and shapes); the `/device` rate limit is `core/rate-limit.ts` | written, not yet proven |
| BUG-0100 | A session moved to another address read as an unknown sign-in | `createSession` from `address-handoff` | packages/auth/test/sign-in/record.test.ts; `apps/web/test/auth/own-sign-in/session-regressions.test.ts` (LAN name and back) | address moves: written, not yet proven; the handoff record is app code the swap does not touch |
| BUG-0178 | Address handoff announced and held as a new sign-in | a replaced session must stay a continuation (2FA arm/disable rotation) | apps/web/test/auth/handoff-sign-in-notice.test.ts; `core/second-factor.test.ts`; `apps/web/test/auth/own-sign-in/session-regressions.test.ts` | rotation and move: written, not yet proven |
| BUG-0282 | Extension reported a changed page during an update | none: asset integrity | packages/core/test/integrity-checker.test.ts | holds: code outside the replaced library, unchanged by the swap |
| BUG-0300 | An ended session did not say why | a session read that ends cookies before the guard reads the reason | `core/session.test.ts` | holds: code outside the replaced library, unchanged by the swap |
| BUG-0387 | Everybody asked for the second step: a missing rotating cookie read as theft | none in the library layer; guard and engine | apps/web/test/auth/session-risk/judge-and-proof.test.ts | holds: code outside the replaced library, unchanged by the swap |
| BUG-0396 | A known computer shown as new on every sign-in | sign-in hooks must still run after our endpoints | apps/web/test/auth/session-risk/device-recognition.test.ts; `apps/web/test/auth/own-sign-in/session-regressions.test.ts` (browser update) | update keeps the session: written, not yet proven; device recognition after sign-in: pending (wiring) |
| BUG-0402 | Every account signed out after switching to a demo account | a cookie written for one session answering for another (device accounts, phase 5) | apps/web/test/auth/session-risk/keys-and-cookies.test.ts; `apps/web/test/auth/own-sign-in/session-regressions.test.ts` (several accounts) | written, not yet proven |
| BUG-0413 | A session in constant use signed out in two days | renewal must keep `expiresAt - expiresIn + updateAge`; ours must never shorten | apps/web/test/auth/session-limits/session-limit-flows.test.ts; `core/session.test.ts`, `core/runtime-flow.test.ts`; `apps/web/test/auth/own-sign-in/session-regressions.test.ts` (lost answer never shortens) | written, not yet proven                                                           |
| BUG-0432 | Refused by a country rule over a wrong IP location | none: firewall and geolocation | packages/core/test/geofeed.test.ts | holds: code outside the replaced library, unchanged by the swap |
| BUG-0436 | A phone's stalled request ended the session as stolen | our endpoints must not rotate or clear on a late request; rotor is outside | apps/web/test/auth/session-risk/rotor-across-navigations.test.ts; `apps/web/test/auth/own-sign-in/session-regressions.test.ts` (late, retried and simultaneous requests). Our endpoints set no rotor cookie | written, not yet proven                                                             |
| BUG-0438 | Desktop on the LAN address asked for a passkey it could not give | a moved session must keep what it continues | packages/auth/test/passkeys/handoff-keeps-passkey.test.ts; `apps/web/test/auth/own-sign-in/session-regressions.test.ts` (LAN name) | move: written, not yet proven; the passkey requirement is code the swap does not touch |
| BUG-0445 | Back to my account failed across tabs after view-as | none: view state on the session row | apps/web/test/components/view-as-sync.test.tsx | holds: code outside the replaced library, unchanged by the swap |
| BUG-0496 | iPhone captive sheet could not sign in | browser client (phase 7) must not become the portal's sign-in | apps/web/test/router/portal/ | holds: code outside the replaced library, unchanged by the swap |
| BUG-0498 | Switch accounts listed but would not switch | prefixed `__Host-`/`__Secure-` cookie names reaching server actions (phase 5) | apps/web/test/account/device-account-actions.test.ts; `apps/web/test/auth/own-sign-in/session-regressions.test.ts` (switching) | switching: written, not yet proven; `__Host-` translation into server actions: pending (wiring) |
| BUG-0508 | Advanced protection refused a code approved on a passkey | sign-in records from `/device/token` (phase 5) | packages/auth/test/account/advanced-protection.test.ts; `core/phase5-differential.test.ts` (`/device/token` session) | pending (wiring): the sign-in record hook keys on `/device/token` |
| BUG-0510 | Passkey button failed in the sideloaded iPhone app | passkey origins and `rpID` (phase 5) | apps/web/test/mobile/app-passkey.test.ts; `core/phase5-differential.test.ts` (https and `apk-key-hash` origins) | origins: written, not yet proven; the sideloaded app itself is client code |
| BUG-0317 | First setup could not sign in | `/sign-in/email` right after provisioning | apps/web/test/auth/new-account-sign-in.test.ts; `core/endpoints-differential.test.ts` | holds: code outside the replaced library, unchanged by the swap |
| BUG-0452 | Phone said unreachable and did not move to a working address | none: connection page | apps/web/test/app/offline-page.test.ts | holds: code outside the replaced library, unchanged by the swap |
| BUG-0453 | iPhone repeatedly unreachable | none: edge and offline page | - | n/a(no sign-in code involved) |
| BUG-0456 | Guest code redeem failed | none: guest portal | apps/web/test/router/portal/ | n/a(no sign-in code involved) |
| BUG-0320 | Public IP access rules | origin check of our router on a LAN or public address | `core/runtime-differential.test.ts` | holds: code outside the replaced library, unchanged by the swap |
| BUG-0360 | Invite links built on the LAN name | none: link building | apps/web/test/domains/app-base-url.test.ts | holds: code outside the replaced library, unchanged by the swap |
| VULN-0003 | Member could read another's session addresses | none: session rows are answered only to their owner by `/list-sessions` | `core/endpoints-differential.test.ts` | holds: code outside the replaced library, unchanged by the swap |
| VULN-0006 | Library endpoints ignored a held (unapproved) session | **our router must run the held-session gate before every protected path**, two-factor included | `core/second-factor.test.ts` (a before hook refuses every `/two-factor/*` protected path) | written, not yet proven; the gate itself is wired by the deployment |
| VULN-0014 | Bind volume reached other accounts' homes | none | - | n/a(deploy volumes) |
| VULN-0024 | Open redirect after sign-in | `callbackURL` checks of our endpoints | `core/endpoints-differential.test.ts` | holds: code outside the replaced library, unchanged by the swap |
| VULN-0038 | Open terminals survived a ban | none: terminal registry | - | n/a(terminal tickets) |
| VULN-0041 | Extension kept keys after disconnect | none: vault tokens | apps/web/test/account/extension-sessions.test.ts | n/a(outside sign-in sessions) |
| VULN-0044 | Password rules only in the client under the password lock | `/two-factor/*` password checks go through the deployment's hasher | - | n/a(accepted design) |
| VULN-0051 | Password replaced from an open session with questions alone | none: recovery actions | apps/web/test/auth/two-factor-step-up-actions.test.ts | holds: code outside the replaced library, unchanged by the swap |
| VULN-0057 | Password reaching the server under the password lock | our password checks must take the same fallback hasher | `createPasswordHasher` fallback | pending (wiring) |
| VULN-0058 | Account key holder | none: chat keys | - | n/a(not sign-in) |
| VULN-0059 | Instance secrets in `.env` | our code takes the secret it is given and reads no file | - | n/a(unchanged) |
| VULN-0061 | Cookies without `__Host-` | cookie names: `wire.ts` still translates at the edge | packages/auth/test/sign-in/host-cookies.test.ts | holds: code outside the replaced library, unchanged by the swap |
| VULN-0064 | API description listed installed apps | none | - | n/a(not sign-in) |
| VULN-0066 | Framework headers | none | - | n/a(not sign-in) |
| commit aaaaa8fcf240a | BUG-0436 | guard and engine, called around the endpoints as today | apps/web/test/auth/session-risk/*, apps/web/test/account/own-vpn-session-guard.test.ts | holds: code outside the replaced library, unchanged by the swap |
| commit 4f84aaeb0facd | BUG-0413 | guard and engine, called around the endpoints as today | apps/web/test/auth/session-risk/*, apps/web/test/account/own-vpn-session-guard.test.ts | holds: code outside the replaced library, unchanged by the swap |
| commit 2e50657ea0cea | sign-in loop and carrier addresses | guard and engine, called around the endpoints as today | apps/web/test/auth/session-risk/*, apps/web/test/account/own-vpn-session-guard.test.ts | holds: code outside the replaced library, unchanged by the swap |
| commit cbb6c3f480a2c | carrier address change raised risk | guard and engine, called around the endpoints as today | apps/web/test/auth/session-risk/*, apps/web/test/account/own-vpn-session-guard.test.ts | holds: code outside the replaced library, unchanged by the swap |
| commit 7922a179866bc | BUG-0436 follow-up: passkey sign-in trusts a flagged device again | guard and engine, called around the endpoints as today | apps/web/test/auth/session-risk/*, apps/web/test/account/own-vpn-session-guard.test.ts | holds: code outside the replaced library, unchanged by the swap |
| commit 59367cec619d5 | BUG-0438 | guard and engine, called around the endpoints as today | apps/web/test/auth/session-risk/*, apps/web/test/account/own-vpn-session-guard.test.ts | holds: code outside the replaced library, unchanged by the swap |
| commit 07e0ae9060891 | BUG-0396 | guard and engine, called around the endpoints as today | apps/web/test/auth/session-risk/*, apps/web/test/account/own-vpn-session-guard.test.ts | holds: code outside the replaced library, unchanged by the swap |
| commit 8702e269bf471 | BUG-0387 | guard and engine, called around the endpoints as today | apps/web/test/auth/session-risk/*, apps/web/test/account/own-vpn-session-guard.test.ts | holds: code outside the replaced library, unchanged by the swap |
| commit 27063024d6cdb | BUG-0300 | guard and engine, called around the endpoints as today | apps/web/test/auth/session-risk/*, apps/web/test/account/own-vpn-session-guard.test.ts | holds: code outside the replaced library, unchanged by the swap |
| commit 8a7b4f2a2a969 | own VPN and Android app never signed out | guard and engine, called around the endpoints as today | apps/web/test/auth/session-risk/*, apps/web/test/account/own-vpn-session-guard.test.ts | holds: code outside the replaced library, unchanged by the swap |
| commit 7ed7094b7b758 | stolen-session detection (must keep catching copies) | guard and engine, called around the endpoints as today | apps/web/test/auth/session-risk/*, apps/web/test/account/own-vpn-session-guard.test.ts | holds: code outside the replaced library, unchanged by the swap |

## A. Formats and crypto

| Unit                                          | Format an installed instance holds                                                                                                                                                                                                                    | Own implementation                                                              | Status                                                |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Signed cookie value                           | `encodeURIComponent(value + "." + base64(HMAC-SHA256(utf8 secret, utf8 value)))`, tag 44 chars ending `=`                                                                                                                                             | `core/cookies.ts` `signCookieValue`, `core/signing.ts` `HMAC_SHA256_BASE64`     | done                                                  |
| Signed cookie read                            | Split at the last `.`; dot before index 1, or a tag not 44 chars ending `=`, is "no cookie"; a bad tag is "invalid"; base64 decoded with `atob` semantics (the 2 spare bits of the last char are ignored)                                             | `readSignedCookie`                                                              | done                                                  |
| Request Cookie header (endpoint side)         | First occurrence of a name wins, value trimmed, one pair of quotes stripped, `%` decoded when it decodes                                                                                                                                              | `readRequestCookies`                                                            | done                                                  |
| Cookie header (helpers Polaris calls)         | Last occurrence wins, RFC 7230 name and RFC 6265 value character sets, tab/space trim only                                                                                                                                                            | `parseCookieHeader`                                                             | done                                                  |
| Set-Cookie parsing and `toCookieOptions`      | Comma-joined lines split sparing `Expires`, lower-cased attributes                                                                                                                                                                                    | `splitSetCookieHeader`, `parseSetCookieHeader`, `toCookieOptions`               | done                                                  |
| Set-Cookie serialization                      | `name=value; Max-Age; Domain; Path; Expires; HttpOnly; Secure; SameSite; Partitioned` in that order; `__Host-` forces Secure, `Path=/`, no Domain; `__Secure-`, `SameSite=None` and `Partitioned` force Secure; Max-Age floored, over 400 days throws | `serializeCookie`, `serializeSignedCookie`                                      | done                                                  |
| Cookie names and attributes                   | `polaris.<stem>`, `SameSite=Lax`, `HttpOnly`, `Path=/`, not Secure inside the boundary (`wire.ts` applies `__Host-`/`__Secure-`)                                                                                                                      | `authCookie`                                                                    | done                                                  |
| Response cookie list                          | Expiring a cookie first drops queued lines for it and its `.N` chunks                                                                                                                                                                                 | `SetCookieList`                                                                 | done                                                  |
| `polaris.session_token`                       | Signed `Session.token`, Max-Age 2592000                                                                                                                                                                                                               | `sessionCookies`                                                                | done                                                  |
| Session token                                 | 32 of `a-zA-Z0-9`, uniform                                                                                                                                                                                                                            | `core/random.ts` `newSessionToken`                                              | done                                                  |
| Session read                                  | Bad or missing tag: no session, no cookie change. Unknown or expired (`expiresAt < now`) row: end `session_token`, `session_data` (+ chunks), `dont_remember`, delete row                                                                             | `core/session.ts` `readSession`                                                 | done                                                  |
| Session renewal                               | Renew when `expiresAt - expiresIn + updateAge <= now` (30 d / 1 d); new `expiresAt = now + expiresIn`, cookie written again; not with `disableRefresh`, not with a valid `polaris.dont_remember`                                                      | `readSession`, `renewalDue`                                                     | done                                                  |
| Renewal race                                  | Row gone between read and write: cookies ended, 401 in the library                                                                                                                                                                                    | `readSession` status `lost`                                                     | done (own test; the library cannot be driven into it) |
| `polaris.session_data` leftovers              | Cookie cache is off; any `session_data` cookie or `.N` chunk is expired on every read                                                                                                                                                                 | `readSession`                                                                   | done                                                  |
| `polaris.dont_remember`                       | Signed `"true"`, no Max-Age; suppresses renewal                                                                                                                                                                                                       | `sessionCookies`, `readSession`                                                 | done                                                  |
| Store errors                                  | The library answers 500 `FAILED_TO_GET_SESSION` with the cookies queued before the failure (only leftover cleanup: a store failure never ends the session cookie); a renewal race answers 401 `FAILED_TO_GET_SESSION` with the session cookies ended  | `readSession` (`SessionStoreFailure`), `readSessionOrFail`                      | done                                                  |
| Password hash                                 | `<32 hex salt>:<128 hex>` = scrypt(N 16384, r 16, p 1, 64 B) of the NFKC password, salt used as its hex text                                                                                                                                          | `core/password.ts` `SCRYPT_LEGACY`                                              | done                                                  |
| Password verify                               | Splits at `:` (first two parts); missing salt or key throws `Invalid password hash`; NFKC-equivalent passwords match                                                                                                                                  | `checkPassword`, `verifyPassword`                                               | done                                                  |
| OPAQUE "unusable" hash                        | Same scrypt form over a random value (`opaque-password.ts`)                                                                                                                                                                                           | `SCRYPT_LEGACY`                                                                 | done                                                  |
| Sealed values                                 | Lower-case hex of `nonce(24)                                                                                                                                                                                                                          |                                                                                 | ciphertext                                            |     | tag(16)`, XChaCha20-Poly1305, key SHA-256(utf8 instance secret); upper-case hex also opens | `core/cipher.ts` `XCHACHA20POLY1305_HEX` | done |
| `TwoFactor.secret`                            | Sealed 32-char string of `a-z0-9A-Z-_`; the authenticator key is its UTF-8 bytes (base32 in the otpauth URI)                                                                                                                                          | `unseal`                                                                        | done (TOTP generation and window: phase 4)            |
| `TwoFactor.backupCodes`                       | Sealed JSON array of 10 `xxxxx-xxxxx` codes (`a-zA-Z0-9`)                                                                                                                                                                                             | `unseal`                                                                        | done (consumption: phase 4)                           |
| Instance-transfer bundle                      | Sealed with the instance secret (`instance-transfer/transfer.ts`)                                                                                                                                                                                     | `seal`, `unseal`                                                                | done (wiring: phase 3)                                |
| Trust-device cookie                           | Signed `polaris.trust_device` = `base64url(HMAC-SHA256(secret, userId + "!" + id)) + "!" + id`, id `trust-device-` + 32 of `a-z0-9A-Z-_`, Max-Age 2592000; `Verification` row id -> userId, 30 days                                                   | `core/tokens.ts` `trustDeviceValue`, `readTrustDeviceValue`, `newTrustDeviceId` | done (rotation on use: phase 4)                       |
| Second-factor challenge                       | Signed `polaris.two_factor` = `2fa-` + 20, Max-Age 600; rows `2fa-<id>` -> userId and `2fa-attempts-2fa-<id>` -> count                                                                                                                                | `newTwoFactorChallengeId`, constants                                            | done (flow: phase 4)                                  |
| Sent code storage                             | `Verification` `2fa-otp-<key>` = `base64url(SHA-256(code)):<attempts>`; 6 digits, 10 min, 5 attempts                                                                                                                                                  | `hashOneTimeCode`                                                               | id formats and data layer done                        |
| QR device codes                               | `device_code` 40 of `a-zA-Z0-9`, `user_code` 8 of `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, 120 s, poll 3 s, client `polaris-dashboard`                                                                                                                     | `randomString` + alphabets                                                      | done (flow: phase 5)                                  |
| Emailed-link token                            | 32 of `a-zA-Z`, stored plain in `Verification`                                                                                                                                                                                                        | `randomString`                                                                  | pending (phase 5)                                     |
| Versioned-secret envelope `$ba$<n>$`          | Written only when a secrets list is configured; Polaris never configures one and its environment never sets the variable that would                                                                                                                   | -                                                                               | n/a (never produced; refused as unrecognized)         |
| Cookie cache (`session_data` compact/JWT/JWE) | Disabled in Polaris                                                                                                                                                                                                                                   | -                                                                               | n/a (only the leftover cleanup applies)               |
| Cookie `prefix` option on `setCookie`         | Not used by Polaris                                                                                                                                                                                                                                   | -                                                                               | n/a                                                   |

## B. Endpoints

Every route the configured instance serves under `/api/auth`, enumerated from
the running library with Polaris's plugin set. "Polaris" names where Polaris
calls it or what it does to it.

| Path                                                                                                                                                             | Method    | Polaris                                                                                                                       | Status                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `/get-session`                                                                                                                                                   | GET       | `lib/session.ts`, `audit-service.ts`, `device-accounts.ts` (`disableRefresh`), `session-keeper.tsx`, `new-account-sign-in.ts` | done (`core/endpoints/session.ts`) |
| `/sign-in/email`                                                                                                                                                 | POST      | Login form; challenged by the second-factor after-hook; captcha-guarded                                                       | done (`core/endpoints/sign-in.ts`) |
| `/sign-out`                                                                                                                                                      | POST      | Sign-out, account switch                                                                                                      | done (`core/endpoints/sign-in.ts`) |
| `/sign-up/email`                                                                                                                                                 | POST      | Closed (`disableSignUp`); accounts are provisioned server-side                                                                | done (`core/endpoints/sign-in.ts`) |
| `/sign-in/social`                                                                                                                                                | POST      | Unused (connected accounts are Polaris's own)                                                                                 | done (`core/endpoints/account.ts`) |
| `/callback/:id`                                                                                                                                                  | GET, POST | Unused                                                                                                                        | done (`core/endpoints/verification.ts`; no provider is set up, so every shape ends at the error page) |
| `/sign-in/magic-link`                                                                                                                                            | POST      | `login-form.tsx`                                                                                                              | written, not yet proven (`core/endpoints/emailed-link.ts`) |
| `/magic-link/verify`                                                                                                                                             | GET       | Emailed link; challenged sign-in                                                                                              | written, not yet proven (`core/endpoints/emailed-link.ts`) |
| `/sign-in/sso`                                                                                                                                                   | POST      | SAML sign-in                                                                                                                  | pending                  |
| `/change-password`                                                                                                                                               | POST      | Cleared-only gate                                                                                                             | done (`core/endpoints/password.ts`) |
| `/change-email`                                                                                                                                                  | POST      | Cleared-only gate                                                                                                             | done (`core/endpoints/user.ts`) |
| `/request-password-reset`                                                                                                                                        | POST      | Rate-limit special rule                                                                                                       | done (`core/endpoints/password.ts`) |
| `/reset-password`                                                                                                                                                | POST      | -                                                                                                                             | done (`core/endpoints/password.ts`) |
| `/reset-password/:token`                                                                                                                                         | GET       | -                                                                                                                             | done (`core/endpoints/password.ts`) |
| `/send-verification-email`                                                                                                                                       | POST      | Rate-limit special rule                                                                                                       | done (`core/endpoints/verification.ts`) |
| `/verify-email`                                                                                                                                                  | GET       | -                                                                                                                             | done (`core/endpoints/verification.ts`; no token is ever minted here, so every token is refused) |
| `/verify-password`                                                                                                                                               | POST      | -                                                                                                                             | done (`core/endpoints/password.ts`) |
| `/update-user`                                                                                                                                                   | POST      | -                                                                                                                             | done (`core/endpoints/user.ts`) |
| `/update-session`                                                                                                                                                | POST      | -                                                                                                                             | done (`core/endpoints/session.ts`) |
| `/delete-user`                                                                                                                                                   | POST      | -                                                                                                                             | done (`core/endpoints/user.ts`) |
| `/delete-user/callback`                                                                                                                                          | GET       | -                                                                                                                             | done (`core/endpoints/user.ts`) |
| `/list-sessions`                                                                                                                                                 | GET       | -                                                                                                                             | done (`core/endpoints/session.ts`) |
| `/revoke-session`                                                                                                                                                | POST      | Cleared-only gate                                                                                                             | done (`core/endpoints/session.ts`) |
| `/revoke-sessions`                                                                                                                                               | POST      | Cleared-only gate                                                                                                             | done (`core/endpoints/session.ts`) |
| `/revoke-other-sessions`                                                                                                                                         | POST      | Cleared-only gate                                                                                                             | done (`core/endpoints/session.ts`) |
| `/list-accounts`                                                                                                                                                 | GET       | -                                                                                                                             | done (`core/endpoints/account.ts`) |
| `/account-info`                                                                                                                                                  | GET       | -                                                                                                                             | done (`core/endpoints/account.ts`) |
| `/link-social`                                                                                                                                                   | POST      | -                                                                                                                             | done (`core/endpoints/account.ts`) |
| `/unlink-account`                                                                                                                                                | POST      | Unused (`freshAge: 0` note in `auth.ts`)                                                                                      | done (`core/endpoints/account.ts`) |
| `/get-access-token`                                                                                                                                              | POST      | -                                                                                                                             | done (`core/endpoints/account.ts`) |
| `/refresh-token`                                                                                                                                                 | POST      | -                                                                                                                             | done (`core/endpoints/account.ts`) |
| `/ok`                                                                                                                                                            | GET       | Health                                                                                                                        | done (`core/endpoints/verification.ts`) |
| `/error`                                                                                                                                                         | GET       | Error page                                                                                                                    | done (`core/endpoints/verification.ts`; the production redirect is the library's, the development page is Polaris's own markup, not diffed) |
| `/two-factor/enable`                                                                                                                                             | POST      | `two-factor-dialogs.tsx`, `enroll-view.tsx`, `two-factor-actions.ts`, `second-factor-enrollment.ts`; protected                | pending                  |
| `/two-factor/disable`                                                                                                                                            | POST      | `two-factor-dialogs.tsx`, `two-factor-actions.ts`; protected                                                                  | pending                  |
| `/two-factor/get-totp-uri`                                                                                                                                       | POST      | -                                                                                                                             | pending                  |
| `/two-factor/verify-totp`                                                                                                                                        | POST      | `two-factor-view.tsx`, `enroll-view.tsx`, `two-factor.ts`; records the second factor                                          | pending                  |
| `/two-factor/send-otp`                                                                                                                                           | POST      | `two-factor-view.tsx`; send gate (429)                                                                                        | pending                  |
| `/two-factor/verify-otp`                                                                                                                                         | POST      | `two-factor-view.tsx`                                                                                                         | pending                  |
| `/two-factor/verify-backup-code`                                                                                                                                 | POST      | `two-factor-view.tsx`                                                                                                         | pending                  |
| `/two-factor/generate-backup-codes`                                                                                                                              | POST      | `two-factor.ts`; protected                                                                                                    | pending                  |
| `viewBackupCodes` (server only)                                                                                                                                  | -         | `two-factor.ts`                                                                                                               | pending                  |
| `/passkey/generate-register-options`                                                                                                                             | GET       | `passkeys-card.tsx`, `security-key-view.tsx`; protected                                                                       | written, not yet proven (`core/endpoints/passkey.ts`) |
| `/passkey/verify-registration`                                                                                                                                   | POST      | Name check, origin backfill; protected                                                                                        | written, not yet proven (`core/endpoints/passkey.ts`) |
| `/passkey/generate-authenticate-options`                                                                                                                         | GET       | Passkey sign-in                                                                                                               | written, not yet proven (`core/endpoints/passkey.ts`) |
| `/passkey/verify-authentication`                                                                                                                                 | POST      | Use stamp, sign-in record                                                                                                     | written, not yet proven (`core/endpoints/passkey.ts`) |
| `/passkey/list-user-passkeys`                                                                                                                                    | GET       | -                                                                                                                             | written, not yet proven (`core/endpoints/passkey.ts`) |
| `/passkey/update-passkey`                                                                                                                                        | POST      | Protected                                                                                                                     | written, not yet proven (`core/endpoints/passkey.ts`) |
| `/passkey/delete-passkey`                                                                                                                                        | POST      | Protected                                                                                                                     | written, not yet proven (`core/endpoints/passkey.ts`) |
| `/device/code`                                                                                                                                                   | POST      | `device-login.ts`; sealed from the network                                                                                    | written, not yet proven (`core/endpoints/device.ts`) |
| `/device`                                                                                                                                                        | GET       | `device-login.ts`; sealed                                                                                                     | written, not yet proven (`core/endpoints/device.ts`) |
| `/device/approve`                                                                                                                                                | POST      | `device-login.ts`; sealed                                                                                                     | written, not yet proven (`core/endpoints/device.ts`) |
| `/device/deny`                                                                                                                                                   | POST      | `device-login.ts`; sealed                                                                                                     | written, not yet proven (`core/endpoints/device.ts`) |
| `/device/token`                                                                                                                                                  | POST      | `device-login.ts`; sealed; sets the session cookie in an after-hook                                                           | written, not yet proven (`core/endpoints/device.ts`) |
| `/multi-session/list-device-sessions`                                                                                                                            | GET       | `device-accounts.ts`; sealed                                                                                                  | written, not yet proven (`core/endpoints/multi-session.ts`) |
| `/multi-session/set-active`                                                                                                                                      | POST      | `device-accounts.ts`; sealed                                                                                                  | written, not yet proven (`core/endpoints/multi-session.ts`) |
| `/multi-session/revoke`                                                                                                                                          | POST      | `device-accounts.ts`; sealed                                                                                                  | written, not yet proven (`core/endpoints/multi-session.ts`) |
| `/sso/saml2/sp/acs/:providerId`                                                                                                                                  | GET, POST | Assertion consumer                                                                                                            | pending                  |
| `/sso/saml2/sp/metadata`                                                                                                                                         | GET       | -                                                                                                                             | pending                  |
| `/sso/saml2/sp/slo/:providerId`                                                                                                                                  | GET, POST | -                                                                                                                             | pending                  |
| `/sso/saml2/logout/:providerId`                                                                                                                                  | POST      | -                                                                                                                             | pending                  |
| `/sso/callback`, `/sso/callback/:providerId`                                                                                                                     | GET       | OIDC side, unused                                                                                                             | pending                  |
| `/sso/register`, `/sso/update-provider`, `/sso/delete-provider`, `/sso/providers`, `/sso/get-provider`, `/sso/request-domain-verification`, `/sso/verify-domain` | various   | Closed (404) by `CLOSED_SSO_PATHS`                                                                                            | pending                  |
| `/polaris/connection-sign-in`                                                                                                                                    | POST      | Polaris plugin (`connection-sign-in.ts`)                                                                                      | written, not yet proven (`core/endpoints/sealed-sign-in.ts`) |
| `/polaris/opaque-sign-in`                                                                                                                                        | POST      | Polaris plugin (`opaque-sign-in.ts`, `sealed-sign-in.ts`)                                                                     | written, not yet proven (`core/endpoints/sealed-sign-in.ts`) |
| `/polaris/device-accounts/enroll`                                                                                                                                | POST      | Polaris plugin (`device-accounts.ts`); sealed                                                                                 | written, not yet proven (`core/endpoints/multi-session.ts`) |

`ASSERTION_PATHS` in `saml-sso.ts` also lists `/sso/saml2/callback/:providerId`,
which the installed SSO package no longer serves; phase 6 decides whether it is
kept as an alias.

## C. Options and behavior Polaris configures

| Unit                 | Value                                                                                                                                                                                                              | Status                                                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instance secret      | `POLARIS_AUTH_SECRET` (signing, sealing, MACs)                                                                                                                                                                     | done (primitives take it)                                                                                                                                                 |
| Session lifetime     | `expiresIn` 30 d, `updateAge` 1 d, `freshAge` 0                                                                                                                                                                    | done                                                                                                                                                                      |
| Cookie prefix        | `polaris`, `useSecureCookies: false`, prefixes applied by `wire.ts`                                                                                                                                                | done                                                                                                                                                                      |
| Ids                  | `randomUUID()` for User, Session, Account, Verification rows                                                                                                                                                       | done (`core/store.ts`; a supplied id is kept)                                                                                                                             |
| Trusted origins      | App URL, `<local>.local`, `http://<local>`, `127.0.0.1`, configured hosts, both schemes                                                                                                                            | done (`core/origin.ts`: the Origin/Referer check, exact and `*`/`?` matching, callback URLs, the sign-in form check; Polaris's list is passed in when wired)              |
| Rate limiter         | On in production: 100 per 10 s; `/sign-in*`, `/sign-up*`, `/change-password*`, `/change-email*` 3 per 10 s; `/request-password-reset`, `/send-verification-email` 3 per 60 s; plugin rules (two-factor and others) | done (`core/rate-limit.ts`; plugin rules in plugin order: `/two-factor/*` 3 per 10 s, `/device` 5 per 120 s, `/sign-in/magic-link*` and `/magic-link/verify*` 5 per 60 s) |
| Email and password   | Enabled, sign-up closed, min length 10, no verification required, hasher wrapped by `passwordHasher` (OPAQUE stand-in, fallback, timing floor)                                                                     | done (`core/endpoints/index.ts`: `createPasswordHasher` with the fallback, proven-password spend and timing floor, 10 to 128 characters; sign-up door closed in `sign-in.ts`) |
| User fields          | `isAdmin`, `username` server-only                                                                                                                                                                                  | done (`core/endpoints/user.ts`: `isAdmin`, `username`, `twoFactorEnabled` refused when given a value; `core/store.ts` `OUTPUT_ORDER`) |
| Hooks                | `hooks.after` sign-in recording; `databaseHooks` user create (SAML sign-up gate), session create before (enforced domains) and after (`onSessionCreated`)                                                          | done as slots (store create hooks fire with the request context, `endpoints.test.ts`; router `after` hooks, phase 2); Polaris's own functions (sign-in recording, enforced-domain gate, `onSessionCreated`) are passed in when the deployment is wired |
| Two-factor plugin    | issuer `Polaris`; OTP 10 min, 5 attempts, stored hashed; backup codes encrypted; trust device 30 d; challenge cookie 10 min; after-hook gate extended to other challenged sign-ins                                 | pending (phase 4)                                                                                                                                                         |
| Passkey plugin       | `rpID` from the request host, `rpName` `Polaris`, pinned origins incl. Android `apk-key-hash`, name check and use stamp hooks                                                                                      | written, not yet proven                                                                                                                                                   |
| Device authorization | 120 s, poll 3 s, client `polaris-dashboard`, network-sealed                                                                                                                                                        | written, not yet proven                                                                                                                                                   |
| Magic link           | TTL `EMAIL_LINK_TTL_SECONDS`, sign-up closed, requester binding, send gate                                                                                                                                         | written, not yet proven                                                                                                                                                   |
| Multi-session        | Network-sealed, `_multi-<token>` cookies                                                                                                                                                                           | written, not yet proven                                                                                                                                                   |
| SSO                  | Domain verification, providers limit 0, InResponseTo validation, IdP-initiated allowed, timestamps required, clock skew 3 min, deprecated algorithms rejected                                                      | pending (phase 6)                                                                                                                                                         |

## D. Hook and context surface Polaris code relies on

| Unit                                                                                                                                  | Used by                                                                                                                               | Status                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createAuthMiddleware`, `createAuthEndpoint`, `APIError` (status names, `message`, `retryAfterSeconds`)                               | `auth.ts`, `saml-sso.ts`, `email-link.ts`, `connection-sign-in.ts`, `sealed-sign-in.ts`, `device-accounts.ts`, `opaque-sign-in.ts`    | done (`Middleware`, `defineEndpoint`, `AuthError`; extra body fields such as `retryAfterSeconds` serialize as given); callers move in phases 3-6                                                          |
| Hook matcher order: plugin `before`/`after` arrays, Polaris wrappers appended after the plugin's own                                  | `gateCodeSends`, `describeTrustedDevices`, `sealDeviceFlow`, `gateOtherSignIns`                                                       | pipeline done (hooks run in the order given: the deployment's own `after` first, then each plugin's); the composition moves with those plugins (phases 4-5)                                               |
| `ctx.context.newSession`, `setNewSession`, `session`, `secret`, `createAuthCookie`, `isTrustedOrigin`, `logger`                       | `auth.ts`, plugins                                                                                                                    | done for `newSession`, `setNewSession`, `session`, `secret`, `isTrustedOrigin` (`createAuthContext`); `createAuthCookie` (`authCookie`) and `logger` are part of `AccountContext` (`core/endpoints/kit.ts`), passed in by the deployment when wired |
| `ctx.getSignedCookie`, `getCookie`, `setSignedCookie`, `setCookie`, `json`, `redirect`, `body`, `query`, `headers`, `request`, `path` | plugins                                                                                                                               | done (`core/endpoint.ts`)                                                                                                                                                                                 |
| `internalAdapter`: `createSession`, `findUserById`, `createUser`, `linkAccount`, `createVerificationValue`, `findVerificationValue`   | plugins, `provision.ts`                                                                                                               | done (`core/store.ts`, plus `findSession`, `updateSession`, `deleteSession`); callers move in phases 3-6                                                                                                  |
| `$context` `password.hash` / `password.verify`                                                                                        | `security.ts`, `account.ts`, `provision.ts`, `opaque-password.ts`, `handlers.ts`, `device-account-actions.ts`, `oauth/login/page.tsx` | done (`createPasswordHasher`, `AccountContext.password`); callers move at wiring |
| `setSessionCookie`                                                                                                                    | `auth.ts`, `connection-sign-in.ts`, `sealed-sign-in.ts`                                                                               | done (`core/endpoints/kit.ts`); callers move at wiring |
| `parseCookies`, `parseSetCookieHeader`, `toCookieOptions`                                                                             | `device-accounts.ts`, `device-login.ts`, `device-account-actions.ts`, `ended-sessions.ts`, `auth-cookies.ts`                          | done (primitives); wiring pending (phase 2)                                                                                                                                                               |
| `hashPassword`, `verifyPassword`                                                                                                      | `auth.ts`, `security.ts`                                                                                                              | done (primitives, and used by `createPasswordHasher`); `auth.ts` and `security.ts` move at wiring |
| `symmetricEncrypt`, `symmetricDecrypt`                                                                                                | `totp.ts`, `instance-transfer/transfer.ts`                                                                                            | done (primitives); wiring pending (phase 4, the two-factor secrets) |

## E. Browser client

| Call                                                       | Where                                          | Status            |
| ---------------------------------------------------------- | ---------------------------------------------- | ----------------- |
| `getSession`                                               | `session-keeper.tsx`, `new-account-sign-in.ts` | pending (phase 7) |
| `signIn.magicLink`                                         | `login-form.tsx`                               | pending           |
| `twoFactor.enable`, `verifyTotp`, `disable`                | `two-factor-dialogs.tsx`, `enroll-view.tsx`    | pending           |
| `twoFactor.sendOtp`, `verifyOtp`, `verifyBackupCode`       | `two-factor-view.tsx`                          | pending           |
| `passkey.addPasskey`                                       | `passkeys-card.tsx`, `security-key-view.tsx`   | pending           |
| Captcha header on guarded paths (`fetchOptions.onRequest`) | `auth-client.ts`                               | pending           |

## F. Tables and columns the library reads or writes

| Table          | Columns                                                                                                                                                                                 | Status                                      |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `User`         | `id`, `name`, `email`, `emailVerified`, `image`, `createdAt`, `updatedAt`, `twoFactorEnabled`, `isAdmin`, `username`                                                                    | data layer done (find, create)              |
| `Session`      | `id`, `token`, `expiresAt`, `ipAddress`, `userAgent`, `userId`, `createdAt`, `updatedAt`                                                                                                | read/renew/delete rules and data layer done |
| `Account`      | `id`, `accountId`, `providerId`, `userId`, `accessToken`, `refreshToken`, `idToken`, `accessTokenExpiresAt`, `refreshTokenExpiresAt`, `scope`, `password`, `createdAt`, `updatedAt`     | hash format and data layer (create) done    |
| `Verification` | `id`, `identifier`, `value`, `expiresAt`, `createdAt`, `updatedAt`                                                                                                                      | id formats done; data layer pending         |
| `TwoFactor`    | `id`, `userId`, `secret`, `backupCodes`, `verified`, `failedVerificationCount`, `lockedUntil`                                                                                           | sealing done; flow pending                  |
| `Passkey`      | `id`, `name`, `publicKey`, `userId`, `credentialID`, `counter`, `deviceType`, `backedUp`, `transports`, `aaguid`, `rpId`, `createdAt` (+ Polaris's own origin and `disabledAt` columns) | pending (phase 5)                           |
| `DeviceCode`   | `id`, `deviceCode`, `userCode`, `userId`, `expiresAt`, `status`, `lastPolledAt`, `pollingInterval`, `clientId`, `scope`, `createdAt` (+ Polaris's own request columns)                  | code formats done; flow pending             |
| `SsoProvider`  | `id`, `issuer`, `oidcConfig`, `samlConfig`, `userId`, `providerId`, `organizationId`, `domain`, `domainVerified`, `createdAt`, `updatedAt` (+ Polaris's own columns)                    | pending (phase 6)                           |

No column changes in any phase: every row written by the library is read as is.

## G. Files that import the library

Source (15): `packages/auth/src/{auth,connection-sign-in,device-accounts,device-login,email-link,opaque-sign-in,saml-sso,sealed-sign-in,security,totp}.ts`,
`apps/web/src/app/device-account-actions.ts`, `apps/web/src/lib/{auth-client,auth-cookies,ended-sessions}.ts`,
`apps/web/src/lib/instance-transfer/transfer.ts`. Tests (4): `packages/auth/test/device-accounts/device-accounts.test.ts`,
`packages/auth/test/sign-in/{email-link-binding,host-cookies,saml-sso}.test.ts`; plus mocks of its modules in
`packages/auth/test/two-factor/totp-for-user.test.ts` and others found by the phase-8 sweep. All pending.

## H. Name references outside imports

124 files, 385 lines when this ledger was written (a case-insensitive search
for the library's name in its hyphenated, underscored, joined and spaced
spellings, excluding the lockfile and the temporary phase-1 files). They are comments, docs (`docs/chat-e2ee-*.md`, `docs/auth-captcha.md`,
`docs/vulnerabilities/*`, `docs/bugs/ci-and-releases/BUG-0371-*`, `docs/finance-port.md`), `README.md`, `ROADMAP.md`,
`package.json` descriptions, `.github/dependabot.yml`, `scripts/audit-allowlist.json`, `docker/.env.example`,
the Prisma schema comments, and nine applied migration files. All pending (phase 8).

**Applied migrations need a decision before phase 8**: nine files under
`packages/db/prisma/migrations/` name the library in SQL comments. Editing an
applied migration changes its checksum, which Prisma compares against
`_prisma_migrations` on installed instances. Rewriting them is not a zero-risk
edit; the safe options are to leave those comments (the one trace left) or to
prove on a real deployment that `migrate deploy` accepts the edited files.

## Upgrade path (crypto agility)

Every stored or issued artifact resolves to a scheme by its own shape, and each
algorithm sits behind a small interface:

| Artifact                  | Interface                                          | Legacy scheme (current default)                             | How a newer one is told apart                                                            |
| ------------------------- | -------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Signed cookies            | `MacScheme` (`signing.ts`)                         | `hmac-sha256-base64`: 44-char padded base64                 | Any tag shape the legacy reader calls "no cookie", e.g. a `v2~` prefix; never `.` or `!` |
| Trust-device MAC          | `MacScheme`                                        | `hmac-sha256-base64url`: 43 chars                           | Same rule                                                                                |
| Password hashes           | `PasswordScheme` (`password.ts`)                   | `scrypt-n16384-r16-p1`: unmarked `salt:key`                 | `$<id>$...` (a legacy salt is hex, never `$`)                                            |
| Sealed values             | `SealScheme` + `KeyDerivation` (`cipher.ts`)       | `xchacha20poly1305-sha256-hex` with `sha256` key derivation | `$<id>$...` (hex never starts with `$`)                                                  |
| Session and device tokens | random strings, stored plain and compared by value | 32 / 40 / 8 chars of fixed alphabets                        | No algorithm to move; a longer token is a new length, read the same way                  |

Each scheme list has the scheme new writes use first, then every scheme still
accepted. Verification returns `outdated` when an artifact verified under any
scheme but the first. To move to a newer scheme:

1. Add the scheme and put it first in its list (`COOKIE_MAC_SCHEMES`,
   `TRUST_DEVICE_MAC_SCHEMES`, `PASSWORD_SCHEMES`, `SEAL_SCHEMES`). Keep every
   older scheme in the list, forever: a browser or row that has not been seen
   since must still verify.
2. Rewrite on the next successful use, where the plaintext is in hand:
   a password that verifies `outdated` is hashed again and stored in the same
   request; a sealed value that opens `outdated` is sealed again and stored;
   a cookie that reads `outdated` is set again in the same response.
3. Never rewrite on a failed check, and never in a background job that would
   need the plaintext.
4. Add the new scheme's vectors to the golden file, and keep the legacy vectors.
   `agility.test.ts` shows the pattern with test doubles.

Nothing in this phase changes a default: every list holds only the legacy
scheme, so every write is byte-identical to what instances hold today.

## Risks found while writing phase 1

- Two cookie parsers with different rules are in use (first-wins vs. last-wins
  and strict). Phase 2 must route each caller to the one it uses today.
- A signed tag is accepted under two spellings (the spare bits of its last
  base64 character); reproduced on purpose, since refusing it would sign out a
  browser whose cookie was respelled by a proxy.
- A signed cookie whose value is empty can be written but never read back
  (the dot is at index 0); reproduced.
- The library's rate limiter is in-memory and on only in production; phase 2
  must reproduce both the limits and the "on only in production" switch.
- A store failure during a session read is a 500, not "signed out"; phase 2
  must keep that distinction so a database hiccup never clears cookies.
- Applied migrations name the library (section H).

## Found while proving phase 2

- Under `NODE_ENV=test` (or `TEST` set) the library skips every origin and
  callback check unless configured otherwise. Reproduced
  (`defaultSkipOriginCheck`) so existing test suites keep their behavior; it is
  never true in production. The side-by-side suite turns the check on
  explicitly on both sides.
- A before-hook that returns `{ context: {...} }` patches what the endpoint is
  given (`body`, `query`, `headers`), not `ctx.context`; a hook that means to
  hand the endpoint a session assigns `ctx.context.session`. Reproduced.
- Cookies a before-hook set before throwing are dropped; an after-hook or a
  `use` middleware that throws keeps them. Reproduced.
- The limiter counts every request before routing, unknown paths and paths
  outside `/api/auth` included. Reproduced.
- The library calls the trusted-origins function twice per state-changing
  request (once for the request context, once in the check); the runtime
  resolves it once per request. Same answer, one fewer lookup.
- An environment variable the library reads for extra trusted origins is never
  set by Polaris (like the versioned-secret list above); not reproduced.
- One deliberate difference, only past 100,000 live limiter buckets: the
  library then drops the oldest-created buckets first, which lets a flood of
  new addresses push a sign-in bucket out and reset its count. The runtime drops
  the least recently used default-rule buckets first and keeps the stricter
  ones, and sweeps expired buckets once a minute instead of on every request.
  Below the cap every answer is the same (expired buckets are never read).
- A trailing `:param` never matches an empty segment (only an optional
  `:param?` would, and no route uses one), so `GET /reset-password` stays 404.

## Left for wiring by phase 5

- The passkey name rule, the turned-off refusal, the use stamp and the origin
  backfill are passed to `passkeyEndpoints` by the deployment
  (`registrationVerified`, `authenticationVerified`); the functions in
  `auth.ts` throw the library's error type and move to `AuthError` then.
- The passkey challenge cookie keeps the stem installed browsers hold
  mid-ceremony; renaming it is a phase 8 decision.
- One difference from the library: a passkey sign-in whose credential id is not
  text finds no passkey, so no request value reaches the query as a filter.
- `device-accounts.ts`, `device-login.ts` and the two app-proved sign-ins call
  the library's server API; at wiring they dispatch these endpoints.
- The installed library could not be read from a checkout here, so the
  versions in `package-lock.json` were read from their published archives,
  integrity checked.

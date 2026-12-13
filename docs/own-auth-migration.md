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
  (`node_modules`, 1.7.14 for the core, passkey and SSO packages, 0.5.1 for its
  utilities) is read to learn exact formats and behavior; Polaris's code is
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

| What                                                                   | Where                                                         |
| ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| Golden vectors, recorded from the real library                         | `dashboard/packages/auth/test/fixtures/own-auth/golden.json`  |
| Their generator (deleted in phase 8)                                   | `dashboard/packages/auth/test/fixtures/own-auth/generate.mjs` |
| Byte-for-byte proof against the vectors (permanent)                    | `dashboard/packages/auth/test/core/golden.test.ts`            |
| Side-by-side with the library on generated inputs (deleted in phase 8) | `dashboard/packages/auth/test/core/differential.test.ts`      |
| Upgrade-path proof                                                     | `dashboard/packages/auth/test/core/agility.test.ts`           |
| Session edge cases the library cannot be driven into                   | `dashboard/packages/auth/test/core/session.test.ts`           |

## Phases

| #   | Scope                                                                                                                                                                                                                     | Status  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| 1   | This ledger, golden vectors, differential harness, the lowest layer (cookies, signing, session read, password hash, sealing, second-factor records) - not wired in                                                        | done    |
| 2   | Endpoint runtime: router at `/api/auth/*`, request context (cookies, body, query, headers), before/after hook pipeline with matchers, error shape and status codes, trusted-origin check, rate limiter, Prisma data layer | pending |
| 3   | Core endpoints: session, sign-in/out, password, sessions, user, verification                                                                                                                                              | pending |
| 4   | Second factor: TOTP, sent codes, backup codes, trusted devices, lockout                                                                                                                                                   | pending |
| 5   | Passkeys, QR device sign-in, emailed links, second accounts on a device                                                                                                                                                   | pending |
| 6   | SAML SSO                                                                                                                                                                                                                  | pending |
| 7   | Browser client (`authClient` replacement)                                                                                                                                                                                 | pending |
| 8   | Removal sweep: dependencies, lockfile, temporary tests, comments, docs                                                                                                                                                    | pending |

Wiring the new code in place of the library happens per phase, each behind the
differential suite for that phase, and each as its own pull request.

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
| Store errors                                  | The library answers 500 `FAILED_TO_GET_SESSION`; the primitive lets the error through for phase 2 to map                                                                                                                                              | `readSession`                                                                   | pending (phase 2 error mapping)                       |
| Password hash                                 | `<32 hex salt>:<128 hex>` = scrypt(N 16384, r 16, p 1, 64 B) of the NFKC password, salt used as its hex text                                                                                                                                          | `core/password.ts` `SCRYPT_LEGACY`                                              | done                                                  |
| Password verify                               | Splits at `:` (first two parts); missing salt or key throws `Invalid password hash`; NFKC-equivalent passwords match                                                                                                                                  | `checkPassword`, `verifyPassword`                                               | done                                                  |
| OPAQUE "unusable" hash                        | Same scrypt form over a random value (`opaque-password.ts`)                                                                                                                                                                                           | `SCRYPT_LEGACY`                                                                 | done                                                  |
| Sealed values                                 | Lower-case hex of `nonce(24)                                                                                                                                                                                                                          |                                                                                 | ciphertext                                            |     | tag(16)`, XChaCha20-Poly1305, key SHA-256(utf8 instance secret); upper-case hex also opens | `core/cipher.ts` `XCHACHA20POLY1305_HEX` | done |
| `TwoFactor.secret`                            | Sealed 32-char string of `a-z0-9A-Z-_`; the authenticator key is its UTF-8 bytes (base32 in the otpauth URI)                                                                                                                                          | `unseal`                                                                        | done (TOTP generation and window: phase 4)            |
| `TwoFactor.backupCodes`                       | Sealed JSON array of 10 `xxxxx-xxxxx` codes (`a-zA-Z0-9`)                                                                                                                                                                                             | `unseal`                                                                        | done (consumption: phase 4)                           |
| Instance-transfer bundle                      | Sealed with the instance secret (`instance-transfer/transfer.ts`)                                                                                                                                                                                     | `seal`, `unseal`                                                                | done (wiring: phase 3)                                |
| Trust-device cookie                           | Signed `polaris.trust_device` = `base64url(HMAC-SHA256(secret, userId + "!" + id)) + "!" + id`, id `trust-device-` + 32 of `a-z0-9A-Z-_`, Max-Age 2592000; `Verification` row id -> userId, 30 days                                                   | `core/tokens.ts` `trustDeviceValue`, `readTrustDeviceValue`, `newTrustDeviceId` | done (rotation on use: phase 4)                       |
| Second-factor challenge                       | Signed `polaris.two_factor` = `2fa-` + 20, Max-Age 600; rows `2fa-<id>` -> userId and `2fa-attempts-2fa-<id>` -> count                                                                                                                                | `newTwoFactorChallengeId`, constants                                            | done (flow: phase 4)                                  |
| Sent code storage                             | `Verification` `2fa-otp-<key>` = `base64url(SHA-256(code)):<attempts>`; 6 digits, 10 min, 5 attempts                                                                                                                                                  | `hashOneTimeCode`                                                               | done (flow: phase 4)                                  |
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
| `/get-session`                                                                                                                                                   | GET       | `lib/session.ts`, `audit-service.ts`, `device-accounts.ts` (`disableRefresh`), `session-keeper.tsx`, `new-account-sign-in.ts` | pending (core read done) |
| `/sign-in/email`                                                                                                                                                 | POST      | Login form; challenged by the second-factor after-hook; captcha-guarded                                                       | pending                  |
| `/sign-out`                                                                                                                                                      | POST      | Sign-out, account switch                                                                                                      | pending                  |
| `/sign-up/email`                                                                                                                                                 | POST      | Closed (`disableSignUp`); accounts are provisioned server-side                                                                | pending                  |
| `/sign-in/social`                                                                                                                                                | POST      | Unused (connected accounts are Polaris's own)                                                                                 | pending                  |
| `/callback/:id`                                                                                                                                                  | GET, POST | Unused                                                                                                                        | pending                  |
| `/sign-in/magic-link`                                                                                                                                            | POST      | `login-form.tsx`                                                                                                              | pending                  |
| `/magic-link/verify`                                                                                                                                             | GET       | Emailed link; challenged sign-in                                                                                              | pending                  |
| `/sign-in/sso`                                                                                                                                                   | POST      | SAML sign-in                                                                                                                  | pending                  |
| `/change-password`                                                                                                                                               | POST      | Cleared-only gate                                                                                                             | pending                  |
| `/change-email`                                                                                                                                                  | POST      | Cleared-only gate                                                                                                             | pending                  |
| `/request-password-reset`                                                                                                                                        | POST      | Rate-limit special rule                                                                                                       | pending                  |
| `/reset-password`                                                                                                                                                | POST      | -                                                                                                                             | pending                  |
| `/reset-password/:token`                                                                                                                                         | GET       | -                                                                                                                             | pending                  |
| `/send-verification-email`                                                                                                                                       | POST      | Rate-limit special rule                                                                                                       | pending                  |
| `/verify-email`                                                                                                                                                  | GET       | -                                                                                                                             | pending                  |
| `/verify-password`                                                                                                                                               | POST      | -                                                                                                                             | pending                  |
| `/update-user`                                                                                                                                                   | POST      | -                                                                                                                             | pending                  |
| `/update-session`                                                                                                                                                | POST      | -                                                                                                                             | pending                  |
| `/delete-user`                                                                                                                                                   | POST      | -                                                                                                                             | pending                  |
| `/delete-user/callback`                                                                                                                                          | GET       | -                                                                                                                             | pending                  |
| `/list-sessions`                                                                                                                                                 | GET       | -                                                                                                                             | pending                  |
| `/revoke-session`                                                                                                                                                | POST      | Cleared-only gate                                                                                                             | pending                  |
| `/revoke-sessions`                                                                                                                                               | POST      | Cleared-only gate                                                                                                             | pending                  |
| `/revoke-other-sessions`                                                                                                                                         | POST      | Cleared-only gate                                                                                                             | pending                  |
| `/list-accounts`                                                                                                                                                 | GET       | -                                                                                                                             | pending                  |
| `/account-info`                                                                                                                                                  | GET       | -                                                                                                                             | pending                  |
| `/link-social`                                                                                                                                                   | POST      | -                                                                                                                             | pending                  |
| `/unlink-account`                                                                                                                                                | POST      | Unused (`freshAge: 0` note in `auth.ts`)                                                                                      | pending                  |
| `/get-access-token`                                                                                                                                              | POST      | -                                                                                                                             | pending                  |
| `/refresh-token`                                                                                                                                                 | POST      | -                                                                                                                             | pending                  |
| `/ok`                                                                                                                                                            | GET       | Health                                                                                                                        | pending                  |
| `/error`                                                                                                                                                         | GET       | Error page                                                                                                                    | pending                  |
| `/two-factor/enable`                                                                                                                                             | POST      | `two-factor-dialogs.tsx`, `enroll-view.tsx`, `two-factor-actions.ts`, `second-factor-enrollment.ts`; protected                | pending                  |
| `/two-factor/disable`                                                                                                                                            | POST      | `two-factor-dialogs.tsx`, `two-factor-actions.ts`; protected                                                                  | pending                  |
| `/two-factor/get-totp-uri`                                                                                                                                       | POST      | -                                                                                                                             | pending                  |
| `/two-factor/verify-totp`                                                                                                                                        | POST      | `two-factor-view.tsx`, `enroll-view.tsx`, `two-factor.ts`; records the second factor                                          | pending                  |
| `/two-factor/send-otp`                                                                                                                                           | POST      | `two-factor-view.tsx`; send gate (429)                                                                                        | pending                  |
| `/two-factor/verify-otp`                                                                                                                                         | POST      | `two-factor-view.tsx`                                                                                                         | pending                  |
| `/two-factor/verify-backup-code`                                                                                                                                 | POST      | `two-factor-view.tsx`                                                                                                         | pending                  |
| `/two-factor/generate-backup-codes`                                                                                                                              | POST      | `two-factor.ts`; protected                                                                                                    | pending                  |
| `viewBackupCodes` (server only)                                                                                                                                  | -         | `two-factor.ts`                                                                                                               | pending                  |
| `/passkey/generate-register-options`                                                                                                                             | GET       | `passkeys-card.tsx`, `security-key-view.tsx`; protected                                                                       | pending                  |
| `/passkey/verify-registration`                                                                                                                                   | POST      | Name check, origin backfill; protected                                                                                        | pending                  |
| `/passkey/generate-authenticate-options`                                                                                                                         | GET       | Passkey sign-in                                                                                                               | pending                  |
| `/passkey/verify-authentication`                                                                                                                                 | POST      | Use stamp, sign-in record                                                                                                     | pending                  |
| `/passkey/list-user-passkeys`                                                                                                                                    | GET       | -                                                                                                                             | pending                  |
| `/passkey/update-passkey`                                                                                                                                        | POST      | Protected                                                                                                                     | pending                  |
| `/passkey/delete-passkey`                                                                                                                                        | POST      | Protected                                                                                                                     | pending                  |
| `/device/code`                                                                                                                                                   | POST      | `device-login.ts`; sealed from the network                                                                                    | pending                  |
| `/device`                                                                                                                                                        | GET       | `device-login.ts`; sealed                                                                                                     | pending                  |
| `/device/approve`                                                                                                                                                | POST      | `device-login.ts`; sealed                                                                                                     | pending                  |
| `/device/deny`                                                                                                                                                   | POST      | `device-login.ts`; sealed                                                                                                     | pending                  |
| `/device/token`                                                                                                                                                  | POST      | `device-login.ts`; sealed; sets the session cookie in an after-hook                                                           | pending                  |
| `/multi-session/list-device-sessions`                                                                                                                            | GET       | `device-accounts.ts`; sealed                                                                                                  | pending                  |
| `/multi-session/set-active`                                                                                                                                      | POST      | `device-accounts.ts`; sealed                                                                                                  | pending                  |
| `/multi-session/revoke`                                                                                                                                          | POST      | `device-accounts.ts`; sealed                                                                                                  | pending                  |
| `/sso/saml2/sp/acs/:providerId`                                                                                                                                  | GET, POST | Assertion consumer                                                                                                            | pending                  |
| `/sso/saml2/sp/metadata`                                                                                                                                         | GET       | -                                                                                                                             | pending                  |
| `/sso/saml2/sp/slo/:providerId`                                                                                                                                  | GET, POST | -                                                                                                                             | pending                  |
| `/sso/saml2/logout/:providerId`                                                                                                                                  | POST      | -                                                                                                                             | pending                  |
| `/sso/callback`, `/sso/callback/:providerId`                                                                                                                     | GET       | OIDC side, unused                                                                                                             | pending                  |
| `/sso/register`, `/sso/update-provider`, `/sso/delete-provider`, `/sso/providers`, `/sso/get-provider`, `/sso/request-domain-verification`, `/sso/verify-domain` | various   | Closed (404) by `CLOSED_SSO_PATHS`                                                                                            | pending                  |
| `/polaris/connection-sign-in`                                                                                                                                    | POST      | Polaris plugin (`connection-sign-in.ts`)                                                                                      | pending                  |
| `/polaris/opaque-sign-in`                                                                                                                                        | POST      | Polaris plugin (`opaque-sign-in.ts`, `sealed-sign-in.ts`)                                                                     | pending                  |
| `/polaris/device-accounts/enroll`                                                                                                                                | POST      | Polaris plugin (`device-accounts.ts`); sealed                                                                                 | pending                  |

`ASSERTION_PATHS` in `saml-sso.ts` also lists `/sso/saml2/callback/:providerId`,
which the installed SSO package no longer serves; phase 6 decides whether it is
kept as an alias.

## C. Options and behavior Polaris configures

| Unit                 | Value                                                                                                                                                                                                              | Status                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| Instance secret      | `POLARIS_AUTH_SECRET` (signing, sealing, MACs)                                                                                                                                                                     | done (primitives take it) |
| Session lifetime     | `expiresIn` 30 d, `updateAge` 1 d, `freshAge` 0                                                                                                                                                                    | done                      |
| Cookie prefix        | `polaris`, `useSecureCookies: false`, prefixes applied by `wire.ts`                                                                                                                                                | done                      |
| Ids                  | `randomUUID()` for User, Session, Account, Verification rows                                                                                                                                                       | pending (phase 2)         |
| Trusted origins      | App URL, `<local>.local`, `http://<local>`, `127.0.0.1`, configured hosts, both schemes                                                                                                                            | pending (phase 2)         |
| Rate limiter         | On in production: 100 per 10 s; `/sign-in*`, `/sign-up*`, `/change-password*`, `/change-email*` 3 per 10 s; `/request-password-reset`, `/send-verification-email` 3 per 60 s; plugin rules (two-factor and others) | pending (phase 2)         |
| Email and password   | Enabled, sign-up closed, min length 10, no verification required, hasher wrapped by `passwordHasher` (OPAQUE stand-in, fallback, timing floor)                                                                     | pending (phase 3)         |
| User fields          | `isAdmin`, `username` server-only                                                                                                                                                                                  | pending (phase 3)         |
| Hooks                | `hooks.after` sign-in recording; `databaseHooks` user create (SAML sign-up gate), session create before (enforced domains) and after (`onSessionCreated`)                                                          | pending (phase 2)         |
| Two-factor plugin    | issuer `Polaris`; OTP 10 min, 5 attempts, stored hashed; backup codes encrypted; trust device 30 d; challenge cookie 10 min; after-hook gate extended to other challenged sign-ins                                 | pending (phase 4)         |
| Passkey plugin       | `rpID` from the request host, `rpName` `Polaris`, pinned origins incl. Android `apk-key-hash`, name check and use stamp hooks                                                                                      | pending (phase 5)         |
| Device authorization | 120 s, poll 3 s, client `polaris-dashboard`, network-sealed                                                                                                                                                        | pending (phase 5)         |
| Magic link           | TTL `EMAIL_LINK_TTL_SECONDS`, sign-up closed, requester binding, send gate                                                                                                                                         | pending (phase 5)         |
| Multi-session        | Network-sealed, `_multi-<token>` cookies                                                                                                                                                                           | pending (phase 5)         |
| SSO                  | Domain verification, providers limit 0, InResponseTo validation, IdP-initiated allowed, timestamps required, clock skew 3 min, deprecated algorithms rejected                                                      | pending (phase 6)         |

## D. Hook and context surface Polaris code relies on

| Unit                                                                                                                                  | Used by                                                                                                                               | Status                                           |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `createAuthMiddleware`, `createAuthEndpoint`, `APIError` (status names, `message`, `retryAfterSeconds`)                               | `auth.ts`, `saml-sso.ts`, `email-link.ts`, `connection-sign-in.ts`, `sealed-sign-in.ts`, `device-accounts.ts`, `opaque-sign-in.ts`    | pending (phase 2)                                |
| Hook matcher order: plugin `before`/`after` arrays, Polaris wrappers appended after the plugin's own                                  | `gateCodeSends`, `describeTrustedDevices`, `sealDeviceFlow`, `gateOtherSignIns`                                                       | pending (phase 2)                                |
| `ctx.context.newSession`, `setNewSession`, `session`, `secret`, `createAuthCookie`, `isTrustedOrigin`, `logger`                       | `auth.ts`, plugins                                                                                                                    | pending (phase 2)                                |
| `ctx.getSignedCookie`, `getCookie`, `setSignedCookie`, `setCookie`, `json`, `redirect`, `body`, `query`, `headers`, `request`, `path` | plugins                                                                                                                               | pending (phase 2; cookie halves done in phase 1) |
| `internalAdapter`: `createSession`, `findUserById`, `createUser`, `linkAccount`, `createVerificationValue`, `findVerificationValue`   | plugins, `provision.ts`                                                                                                               | pending (phase 2)                                |
| `$context` `password.hash` / `password.verify`                                                                                        | `security.ts`, `account.ts`, `provision.ts`, `opaque-password.ts`, `handlers.ts`, `device-account-actions.ts`, `oauth/login/page.tsx` | pending (phase 3)                                |
| `setSessionCookie`                                                                                                                    | `auth.ts`, `connection-sign-in.ts`, `sealed-sign-in.ts`                                                                               | pending (phase 2; serialization done)            |
| `parseCookies`, `parseSetCookieHeader`, `toCookieOptions`                                                                             | `device-accounts.ts`, `device-login.ts`, `device-account-actions.ts`, `ended-sessions.ts`, `auth-cookies.ts`                          | done (primitives); wiring pending (phase 2)      |
| `hashPassword`, `verifyPassword`                                                                                                      | `auth.ts`, `security.ts`                                                                                                              | done (primitives); wiring pending (phase 3)      |
| `symmetricEncrypt`, `symmetricDecrypt`                                                                                                | `totp.ts`, `instance-transfer/transfer.ts`                                                                                            | done (primitives); wiring pending (phases 3-4)   |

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

| Table          | Columns                                                                                                                                                                             | Status                                           |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `User`         | `id`, `name`, `email`, `emailVerified`, `image`, `createdAt`, `updatedAt`, `twoFactorEnabled`, `isAdmin`, `username`                                                                | pending (phase 2)                                |
| `Session`      | `id`, `token`, `expiresAt`, `ipAddress`, `userAgent`, `userId`, `createdAt`, `updatedAt`                                                                                            | read/renew/delete rules done; data layer pending |
| `Account`      | `id`, `accountId`, `providerId`, `userId`, `accessToken`, `refreshToken`, `idToken`, `accessTokenExpiresAt`, `refreshTokenExpiresAt`, `scope`, `password`, `createdAt`, `updatedAt` | hash format done; data layer pending             |
| `Verification` | `id`, `identifier`, `value`, `expiresAt`, `createdAt`, `updatedAt`                                                                                                                  | id formats done; data layer pending              |
| `TwoFactor`    | `id`, `userId`, `secret`, `backupCodes`, `verified`, `failedVerificationCount`, `lockedUntil`                                                                                       | sealing done; flow pending                       |
| `Passkey`      | `id`, `name`, `publicKey`, `userId`, `credentialID`, `counter`, `deviceType`, `backedUp`, `transports`, `aaguid`, `rpId`, `createdAt` (+ Polaris's own origin and `disabledAt` columns) | pending (phase 5)                                |
| `DeviceCode`   | `id`, `deviceCode`, `userCode`, `userId`, `expiresAt`, `status`, `lastPolledAt`, `pollingInterval`, `clientId`, `scope`, `createdAt` (+ Polaris's own request columns)              | code formats done; flow pending                  |
| `SsoProvider`  | `id`, `issuer`, `oidcConfig`, `samlConfig`, `userId`, `providerId`, `organizationId`, `domain`, `domainVerified`, `createdAt`, `updatedAt` (+ Polaris's own columns)                | pending (phase 6)                                |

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
`docs/vulnerabilities/*`, `docs/bugs/BUG-0371-*`, `docs/finance-port.md`), `README.md`, `ROADMAP.md`,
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

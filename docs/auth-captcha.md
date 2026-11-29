# Sign-in check (captcha)

Every endpoint where somebody who is not signed in can guess a password, probe
for an account or make Polaris send mail asks for a sign-in check first. The
check is verified on the server; the widget in the browser only produces the
proof. It works on an install that never opened the setting: the built-in proof
of work is the default and needs no keys, no `.env` value and no internet.

Code: `dashboard/apps/web/src/lib/captcha/`. Admin screen: Management >
Security > Sign-in check.

## Options

| Provider | Default | Trade-off |
| --- | --- | --- |
| Built in (proof of work) | yes | Nothing leaves the server and it works offline, but a bot with spare CPU can still pay the cost. |
| hCaptcha | no | Stronger bot detection with a privacy focus; browsers contact hCaptcha and some people get a puzzle. |
| reCAPTCHA Enterprise | no | Google's risk score, usually invisible; sends visitor signals to Google and needs a Google Cloud project. |
| Cloudflare Turnstile | no | Free and usually invisible; browsers contact Cloudflare. |

The provider and its keys live in the `Setting` table under `captcha.provider`.
The secret (the reCAPTCHA Enterprise API key) is sealed with the instance master
key, like every other stored credential, and is never sent back to the page.
A secret the master key no longer opens makes the instance run the built-in
check rather than refuse every sign-in.

The admin screen tests the keys against the provider before it saves them (and
Save runs the test again on the server). The test verifies a token that cannot
be valid: good keys answer "bad token", bad keys answer "bad secret" or an
authorization error. The site key itself is only proven by a real widget, at the
first sign-in.

## What is protected

better-auth endpoints (`GUARDED_AUTH_PATHS` in `shared.ts`), POST only:

- `/sign-in/email`, `/sign-in/username`
- `/sign-in/magic-link`, `/sign-in/email-otp`
- `/sign-up/email`
- `/forget-password`, `/request-password-reset`
- `/email-otp/send-verification-otp`

Plus, outside better-auth:

- the OPAQUE password steps that test a password before there is a session
  (`lib/chat/e2ee/handlers.ts`, ops `sign-in-start`, `verify-start` and
  `adopt-finish`); `sign-in-client.ts` earns a proof for each of them
- account recovery requests (`requestRecoveryAction`)
- invite code lookup and acceptance (`lookupInviteCodeAction`, `acceptInviteAction`);
  an invite code that does not exist, or a wrong one-time password, counts as a
  failure toward the next proof's difficulty

The browser client (`lib/auth-client.ts`) attaches a fresh proof to every
guarded better-auth request in one `onRequest` hook, so a new call site cannot
forget it. The proof travels in the `x-polaris-captcha` header (base64url JSON).

## What is exempt, and why

Each of these already carries a proof that a guesser cannot produce:

- passkey sign-in (a signed WebAuthn assertion)
- QR / device approval (approved from a device that is already signed in)
- single sign-on and connection sign-in (the identity provider authenticated the person)
- the emailed magic link's verify step (the link's token)
- the second-factor step (the challenge cookie the password step issued)
- recovery completion (`completeRecoveryAction`, the approved ticket)
- first-run setup (`completeSetupAction` only works while no user exists; the
  sign-in right after it is guarded and gets its proof automatically)

Server code calling `auth.api.*` bypasses the HTTP handler and is not checked.

Clients outside the web page never post a password to a guarded endpoint: the
desktop app and the Android and iOS apps show the web sign-in page itself (which
earns its proof like any browser), and the browser extension and Polaris
Terminal connect through their own approval flows (`/api/extension/authorize`,
`/api/terminal/authorize`), approved by somebody already signed in.

## Proof of work

ALTCHA v2 format via `altcha-lib` 2.8.0 (MIT, pinned), PBKDF2/SHA-256, 1000
iterations per attempt, deterministic mode: the server picks the counter and
signs both the challenge and the derived key, so verifying costs one HMAC.

- Challenges live 5 minutes and are single-use: the signature's hash is
  claimed as a `captcha-used:*` row in `RateLimitCounter`; a second claim hits
  the unique key and is refused as replayed. Rows expire and are swept by the
  existing rate-limit sweep.
- The signing secret is generated on first use, stored sealed in `Setting`
  `captcha.pow.secrets`, and rotated weekly through a compare-and-swap; the
  previous secret keeps verifying, so a rotation never refuses a challenge
  handed out a moment before it.
- The browser solves it with Web Crypto. A page that has none - Polaris opened
  by its LAN address over plain http is not a secure context - solves it with
  `@noble/hashes` PBKDF2 instead (same result, slower), so it can still sign in.
- If the spent-challenge table cannot be written, the request is accepted and
  the failure logged: the signature and expiry still hold, and refusing would
  lock everybody out.

### Adaptive difficulty

Difficulty is a level from 0 to 6, signed into the challenge's data; each level
doubles the expected work. Password failures are counted per address
(`captcha-fail:ip:*`) and per account named (`captcha-fail:acct:*`) for one hour.
The first three are free; each one after raises the level by one. A challenge
solved at a lower level than the caller now owes is refused as too easy, so work
done while in good standing cannot be spent after the failures started.

## Third-party providers and fallback

With a provider selected, the browser runs its widget invisibly (it only shows
itself when the provider insists on an interaction) and also solves a proof of
work. The server:

1. verifies the token with the provider (5 second timeout);
2. pass: accepted. Fail (bad, expired or reused token, low score, wrong action):
   refused;
3. unavailable (network error, 5xx, unreadable answer, or an error code that
   means our own keys are wrong): logged, and the proof of work decides;
4. no token at all (widget blocked, offline): logged, and the proof of work
   must be solved at the caller's level **+2**. The browser asks for a challenge
   at that level when its widget gave nothing.

This keeps sign-in available when a provider is down or blocked (availability
over lockout) while making the no-widget path costlier than the normal one.

reCAPTCHA Enterprise: the action is `polaris_sign_in`, and scores below 0.5
(Google's suggested starting threshold) are refused.

## Verification endpoints

Checked against the official documentation on 2026-11-29:

- hCaptcha: `POST https://api.hcaptcha.com/siteverify`,
  `application/x-www-form-urlencoded`, fields `secret`, `response`, `remoteip`,
  `sitekey`; answers `success` and `error-codes` (`invalid-input-secret`,
  `sitekey-secret-mismatch`, `not-using-dummy-passcode` read as configuration
  errors).
- Cloudflare Turnstile: `POST https://challenges.cloudflare.com/turnstile/v0/siteverify`,
  form or JSON, fields `secret`, `response`, `remoteip`; answers `success` and
  `error-codes`. Tokens are valid for 300 seconds and at most 2048 characters.
- reCAPTCHA Enterprise: `POST https://recaptchaenterprise.googleapis.com/v1/projects/PROJECT_ID/assessments?key=API_KEY`,
  JSON `{ event: { token, siteKey, expectedAction, userIpAddress } }`; answers
  `tokenProperties.valid`, `tokenProperties.invalidReason`,
  `tokenProperties.action` and `riskAnalysis.score`.

## Sources

- altcha-lib: https://github.com/altcha-org/altcha-lib
- hCaptcha server-side verification: https://docs.hcaptcha.com/#verify-the-user-response-server-side
- Cloudflare Turnstile server-side validation: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
- reCAPTCHA Enterprise assessments: https://docs.cloud.google.com/recaptcha/docs/create-assessment-website
- OWASP Authentication Cheat Sheet (automated attacks, CAPTCHA as one layer): https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html

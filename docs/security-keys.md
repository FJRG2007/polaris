# Passkeys and hardware security keys

How Polaris handles passkeys and roaming FIDO2/U2F authenticators (YubiKey,
SoloKey, Google Titan and similar), what an administrator can require, and the
gaps that remain. Written from the code as of 2026-12-12.

## What works today

| Area | State |
| --- | --- |
| Several keys per account | Yes. Account > Security > Passkeys registers any number; each must have a distinct name. |
| Security keys as passkeys | Yes. Registration never sets `authenticatorAttachment`, so the browser offers USB, NFC and Bluetooth keys as well as the device's own passkey. |
| User verification (PIN, biometrics) | `userVerification: "preferred"`, the passkey plugin's default: a key with a PIN asks for it, a key without one still works. |
| Resident and non-resident credentials | `residentKey: "preferred"`. A key with no room for a discoverable credential still registers one that is not discoverable; sign-in narrows the prompt to the typed account's credentials (`lib/passkey-sign-in.ts`), so both kinds sign in. |
| Removing a key | Account > Security. Refused for the last key when the instance requires keys of that account (see below). |
| Turning a key off, without removing it | Yes. Account > Security > Passkeys, behind a fresh second step (`setPasskeyEnabledAction`, `passkey-actions.ts`). Held to the same floor as removing one - a turned-off key does not count toward what remains. It stays registered, cannot sign in or confirm a step-up while off (`refuseDisabledPasskey`, `packages/auth/src/auth.ts`), and can turn itself back on with its own fresh assertion. |
| Step-up for sensitive actions | Yes. A passkey or security key that works on the current address is offered first (`packages/auth/src/passkey-step-up.ts`, `apps/web/src/lib/passkey-step-up.ts`); the authenticator, delivered codes and password follow. The challenge is bound to the open session and to one purpose and is single-use, so it never opens a new session the way the sign-in ceremony does. |
| One passkey on every host | Yes, in Chrome, Edge and Safari. See "Passkeys across hosts" below. |
| Vault unlock | `lib/vault/passkey-client.ts` asks for `userVerification: "required"` and works with any authenticator that supports the PRF extension; many security keys do not, and the Vault says so. A turned-off key cannot unlock it or enroll for it. |

## Passkeys across hosts

A passkey is bound to one relying party, and one Polaris answers on several
hosts (its published address, configured domains, the tunnel subdomain, the
tailnet name, the LAN name). The relying party is the instance's own published
host - never a parent domain it does not serve. A name under the published host
(a subdomain) shares its passkeys there under plain WebAuthn, with no browser
check needed: an authenticator always accepts a relying party that is the
current host or one of its registrable superdomains. Every other host reaches
it through WebAuthn Related Origin Requests instead:

- `GET /.well-known/webauthn` (`apps/web/src/app/.well-known/webauthn/route.ts`)
  lists the live hosts as HTTPS origins, read from the same host list sign-in
  trusts on every request, so adding or removing a domain changes it with no
  restart. It is rendered by `passkeyRelatedOrigins` (`packages/core`), which
  walks the hosts the way the specification's browser does and stops at five
  registrable-domain labels (Chrome's limit); hosts under the published one need
  no entry, and names the public suffix list cannot place (`.local`, a bare
  machine name) or IPs are left out because browsers skip them. The published
  host comes first, then configured domains, so the least likely names are the
  ones dropped.
- Only an HTTPS published address on the default port can share passkeys: the
  browser fetches the list over HTTPS only. Otherwise every host keeps its own
  passkeys, as before.
- Each screen that raises a prompt checks the browser
  (`PublicKeyCredential.getClientCapabilities().relatedOrigins`,
  `lib/passkey-relying-party.ts`) and sets the `polaris-passkey-rp` cookie only
  when it is supported. With the cookie, a ceremony on a listed host runs under
  the published host (`resolvePasskeyHere`, `packages/auth/src/auth.ts`); without
  it, it stays on the host, which is what an older client, Firefox and any
  browser that cannot say get. A name under the published host needs none of
  this - it relates regardless of the cookie or the browser. The request only
  chooses between those two: the host has to be trusted first, the published
  host only counts when it is that host, a name under it, or lists that host,
  and the origin is still pinned to the host.
- Where the published host's passkeys cannot be used - a browser without the
  feature, or a host the list cannot hold - the sign-in, security key and
  Account > Security screens say so and link to the same page on the published
  host.
- Passkeys made on a host before keep working there. Each row records the
  relying party it was registered under (`Passkey.rpId`; rows from before that
  column are the published host's, which is how they were issued), sign-in
  hints carry it, and the ceremony stays on the host (`x-polaris-passkey-rp:
  own`) when every credential of the typed account here is bound to it, or after
  a prompt under the published host comes back empty and the host holds some of
  its own. Step-ups accept either relying party and issue the challenge under
  the first one the account's keys answer to. No migration was needed.
- Account > Security > Passkeys lists the hosts each passkey works on: its own
  relying party, the instance's hosts under it, and - in a browser that can use
  them - the related hosts.

## Requiring passkeys or security keys

Admin > Security > **Require passkeys or security keys**: Nobody (default),
Administrators, Everyone.

- Nothing changes for anybody until an administrator picks Administrators or
  Everyone. A policy stored before the setting existed reads as Nobody.
- A covered account's session must have been opened with a passkey or a
  security key (`SessionState.signInMethod = "passkey"`). Any other session -
  password, emailed link, connected account, QR code, or one whose sign-in was
  never recorded - is held on `/oauth/security-key` at its next request,
  including sessions opened before the requirement was turned on.
- That screen signs in again with a key. An account with no key registers one
  there first (password confirmed, as on the account page), then signs in with
  it. Registering alone does not release the session: it was still opened with
  something a look-alike site could collect.
- Saving the requirement is refused while the administrator saving it has no
  key, which also proves keys work at this instance's address. An instance on a
  bare IP cannot register passkeys at all, so it cannot turn this on.
- The last key of a covered account cannot be removed or turned off (checked
  in a serializable transaction, so two removals or toggles cannot race past
  it; a turned-off key does not count as remaining either).
- Recovery cannot downgrade a covered account: a password reset or a recovery
  sign-in opens a password session, which the guard holds like any other until
  the person signs in with a key.

- A covered account with no key yet enrolls its first one from a session opened
  with its password (and second factor, when it has one). That first enrollment
  is as strong as that sign-in; every sign-in after it needs the key.
- Somebody who has lost every key they registered cannot get past the screen,
  and no recovery path deletes keys. Until an administrator recovery for keys
  exists, the way back is an administrator narrowing the requirement (Everyone
  to Administrators, or Nobody) while the person registers a new key.

Enforced in `guardSession` (`lib/session-guard.ts`), after the second-factor
requirement, so an account owing both arms the second factor first.

## Gaps

- **No attestation, so no allowlist of key models.** The passkey plugin
  hard-codes `attestationType: "none"` and never verifies an attestation
  statement. With `none`, browsers may replace the AAGUID with zeros, and an
  unverified AAGUID can be forged by any client. Requiring hardware-bound or
  FIPS-certified keys therefore cannot be done safely as configured. Doing it
  properly means: request `direct` attestation, verify the statement against the
  FIDO Metadata Service BLOB (signed JWT, root certificate pinned, refreshed on a
  schedule and cached for offline instances), refuse registrations whose AAGUID
  is not on the administrator's list, and keep the verified result with the
  credential. That is a patch to the plugin's registration endpoint plus a
  metadata refresher, not a setting.
- **Key model labels** follow from the same limit: the `aaguid` column is stored,
  but it is only meaningful when the browser kept it and only trustworthy once
  attestation is verified.
- **API keys, MCP tokens and app passwords** are not sessions and are not
  covered by the requirement.
- **Polaris Desktop (Electron).** Not changed here and not exercised on a device.
  WebAuthn runs in Electron's Chromium: on Windows through the system WebAuthn
  API (Windows Hello and USB/NFC keys); on macOS, Electron does not offer
  iCloud Keychain passkeys, and security-key support there is unverified.
- **Android app.** The WebView enables WebAuthn for the app
  (`WEB_AUTHENTICATION_SUPPORT_FOR_APP`, `MainActivity.java`) and the server
  accepts the app's own origin, so passkeys and keys go through Android's
  credential manager where the OS supports it. Not exercised on a device.
- **iOS app.** No `webcredentials` associated domain is configured, so
  WKWebView offers no passkeys or security keys. A covered account cannot sign
  in from the iOS app; it has to use the browser.

# Incident response

What to do when something in a Polaris deployment may be in the wrong hands:
who acts, in what order, and which button in Polaris does each step. Every
step below is a press in the interface unless it says otherwise; the few that
are not are named as gaps, with the vulnerability entry that tracks them.

Roles:

- **Owner**: the person whose account or device is affected.
- **Administrator**: anyone with the instance's admin role (Admin pages).
- **Operator**: whoever runs the machine Polaris is installed on. Usually the
  administrator; only they can reach the host, the router or the registrar.

Every press below is written to the audit log (Admin > Activity), which is the
first thing to read afterwards and the evidence a later review needs
(docs/compliance.md).

## Signals that start a playbook

| Signal                                                                                                                                                                           | Where it shows                                           | Playbook                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------- |
| "Your account was signed in to" from a place the owner does not recognize                                                                                                        | Bell, email if enabled (`account.session.opened`)        | 2                                                                         |
| "A session was used by somebody else" (session bound to another browser or address, an old copy of its rotating cookie, a changed system, or a device key that answered wrongly) | Bell and email (`account.session.compromised`, critical) | 2                                                                         |
| "A new device was added to your encrypted chats" the owner did not add                                                                                                           | Bell (`notifySealedDeviceAdded`)                         | 1 or 2                                                                    |
| "The security key of X has changed" on a chat, or "keyLogForeign" above sealed chats                                                                                             | Chat                                                     | 2 (for the owner's own key), 5 (for a log contradiction)                  |
| "keyLogFailed" or "keyLogReset" above sealed chats with no planned master key change                                                                                             | Chat                                                     | 5                                                                         |
| A device lost, stolen, sold or used by someone else                                                                                                                              | The owner                                                | 1                                                                         |
| "A device you share was reported lost" (another account on the same browser or computer reported one)                                                                            | Bell and email (`account.session.sharedDevice`)          | none owed - the session named is already ended; review Account > Sessions |
| "A member reported a lost device"                                                                                                                                                | Bell and email (`org.member.deviceLost`)                 | 1 (organization review step)                                              |
| Code integrity shows "changed" or "cannot verify" when it used to verify                                                                                                         | Admin > Security, Code integrity; the extension          | 5                                                                         |
| A backup drive, database dump, `.env` file or server image leaves the operator's control                                                                                         | The operator                                             | 3 and 4                                                                   |
| A third-party credential (Git provider, DNS, mail relay, captcha) used from somewhere unknown                                                                                    | That provider's alert                                    | 4                                                                         |
| Unusual admin actions in the audit log                                                                                                                                           | Admin > Activity                                         | 3                                                                         |

## Playbook 1: a device is lost or compromised

Goal: nothing on that device reaches the account again, and nothing said from
now on is sealed to it.

1. **Owner, from any other signed-in device**: Account > Sessions, "Lost or
   compromised device" > **Secure a device**, choose it, **Secure my account**.
   In one press this:
   - signs out every session, device sign-in and extension connection on it,
     and blocks it when it identifies itself with a device key;
   - forgets every remembered browser, so the next sign-in anywhere asks for the
     second step;
   - removes the passkeys created on it and the encrypted-chat lock each one
     opened (the last passkey an instance requires is kept, and the screen says
     so);
   - takes every other encrypted-chat device of the account out of every
     conversation. This browser stays; the owner's other browsers rejoin when
     they next open a chat, and the account is notified.
   - signs out, on that same browser or computer only, any other account that
     is also signed in there, and tells each one it was signed out and why -
     never by whom, and never its sessions anywhere else;
   - tells the owners and administrators of every organization the reporter
     belongs to or runs (at most once a day per organization), and lists the
     reporter's organization API tokens, readable secrets and open share links
     for review - never revoked, rotated or deleted by this press.
2. **Owner**: Account > Security, **change the password**. Without this,
   whoever has the device and saw the password can sign back in.
3. **Owner**: if the vault was open on it, change the passwords stored there,
   most important first.
4. **Owner**: Account > Security, **Rotate my keys** (the lost-device screen
   links to it, and Security marks it as recommended). The account key behind
   encrypted chats and Drive is replaced; the old one stays sealed inside the
   new, so history stays readable, and what is sealed from then on is out of
   the lost device's reach. Then create the new recovery kit it offers: the old
   kit opens only the old key.
5. **Owner, if no other device is at hand**: sign in on a new device with the
   password, passkey or recovery kit, then do step 1 from there.
6. **Administrator, if the owner cannot sign in at all**: Admin > Users > the
   account > Sessions, end its sessions; then Admin > Users > the account >
   Security to help with recovery.

Every one of these presses - and signing out or blocking any other device,
disconnecting an extension, removing an encrypted-chat device or a passkey -
first asks the owner to confirm it is them (a passkey that works on this
address, their second factor, or their password over OPAQUE when they have
none), and the proof holds for two minutes on that session only. A stolen
device that is still signed in therefore cannot use these moves against its
owner without that second step.

Limits: what the device already opened stays readable on it, and until the
owner rotates (step 4) the account key it holds still opens what is sealed for
the account. After the rotation, a conversation's current epoch stays under
the old key until that conversation's next commit, which the retired devices
force at its next send (VULN-0058).

## Playbook 2: an account is taken over

Signals: sign-in alerts, a password or 2FA change the owner did not make, a new
encrypted-chat device.

1. **Owner, from a device still signed in**: Account > Security,
   **Lock this account down**. Nothing about the account's protection can be
   changed and no new sign-in works while it is on; an administrator is told.
2. **Owner**: Account > Sessions, **Sign out everywhere else**, then "Lost or
   compromised device" for any device that is not theirs (Playbook 1, step 1).
3. **Owner**: change the password, review passkeys and two-factor methods on
   Account > Security, remove what they did not add, and create a new recovery
   kit.
4. **Owner**: Account > Connections and API keys: revoke what they do not
   recognize.
5. **Owner**: lift the lockdown once the above is done.
6. **Owner with no device left signed in**: account recovery from the sign-in
   page. **Administrator**: Admin > Users > the account, end its sessions and
   follow the safety queue (Admin > Safety) for the recovery request.

## Playbook 3: the server or its database is breached

Signals: a backup, dump or disk image out of the operator's control; changes on
the host nobody made; Code integrity no longer verifying; unexplained admin
actions in Admin > Activity.

What an attacker holds, and what it is worth (detail in the audit,
`docs/vulnerabilities/VULN-0059-*`):

| Held                                                                       | Worth                                                                                              |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Session rows and remembered-browser passes                                 | Sign-in as anyone, until ended                                                                     |
| API keys, device sign-ins, extension tokens                                | Nothing directly: stored as hashes                                                                 |
| Sealed chats, history keys, Drive keys, recovery-kit envelopes             | Nothing without a lock secret                                                                      |
| OPAQUE records and password envelopes, **plus** the master key from `.env` | Offline password guessing per account; a weak password opens that account's sealed chats and Drive |
| Connector, OAuth, deploy and captcha secrets, **plus** the master key      | Every third-party credential the server held                                                       |

Steps:

1. **Operator**: stop the leak first: take the copy back, close the exposed
   port or share, revoke the access that was used. This is outside Polaris.
2. **Administrator**: Admin > Security, **Respond to a breach**. Choose:
   - **Sign everyone out**: ends every browser session and extension
     connection except the administrator's own, which makes every stolen
     cookie and session token worthless;
   - **Forget every remembered browser**;
   - **Tell every account**: a critical announcement on every bell and as a
     banner on every page, with the administrator's own words or the standard
     notice. End the banner later from Admin > Announcements.
3. **Administrator**: rotate every integration secret the server held, each
   from its own page: outbound webhooks (Automations > Webhooks), deploy
   hooks (the deploy project's hooks), telemetry project keys, the captcha
   keys (Admin > Security), connected accounts and OAuth apps (Admin >
   Integrations). Revoke and re-issue at each provider where the secret came
   from there.
4. **Every owner** (the announcement says so): change the password, review
   Account > Sessions, and create a new recovery kit if they want certainty.
   A strong password is what stands between a full breach and their sealed
   data.
5. **Administrator**: read Admin > Activity back to before the breach and keep
   an export of it.
6. **Gap**: the instance auth secret and master key cannot be replaced from the
   interface (VULN-0059). Until that ships, a breach that included `.env` is
   answered by the steps above; replacing those two values today means a
   reinstall with an export and import of the whole of Polaris.

## Playbook 4: one secret leaked

| Secret                                  | Step                                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A user's password                       | Owner: change it on Account > Security; then Playbook 2 if it was used                              |
| A user's API key or device sign-in      | Owner: Account > API keys or Account > Sessions, revoke it                                          |
| A webhook, deploy hook or telemetry key | Its page: rotate (the old one stops at once); update the sender                                     |
| A connected account's token             | Admin > Integrations or Account > Connections: disconnect and connect again; revoke at the provider |
| A captcha key                           | Admin > Security, captcha card: replace it; rotate at the provider                                  |
| A recovery kit                          | Owner: Account > Security, create a new kit (the old code opens nothing)                            |
| The auth secret or master key           | Playbook 3 (gap VULN-0059)                                                                          |

## Playbook 5: malicious or altered client code

A server that sends altered JavaScript can read a password as it is typed and a
key as it is opened; no encryption underneath stops it (docs/integrity.md).

Signals: Code integrity "changed"; the extension's check failing; a key-log
contradiction ("keyLogFailed") or a reset nobody planned ("keyLogReset").

1. **Administrator**: Admin > Security, Code integrity, **Check again**. If it
   says changed, treat the server as breached: Playbook 3.
2. **Administrator**: Admin > Updates, apply the latest update, which replaces
   the application files with the signed build.
3. **Owners**: do not trust a "keyLogReset" notice ("Trust this key") unless
   the administrator says the master key was changed on purpose. Until then
   sealed chats keep refusing the new key, which is the safe default.
4. **Owners**: after the server is clean, change the password (it may have been
   read) and create a new recovery kit.

Limits: the content security policy is report-only and Trusted Types is not
used yet (docs/integrity.md, "Not done yet"), so an injected script is
reported, not blocked.

## After any incident

- Export the audit log for the period (Admin > Activity, Admin > Evidence).
- File what was found as `docs/vulnerabilities/VULN-NNNN` and a row in its
  README; a bug as `docs/bugs/<folder>/BUG-NNNN-<slug>.md` (the folder and the
  next number are in `docs/bugs/README.md`; its row is written for you).
- Review this document: every step that needed something other than a press
  in Polaris is a gap to close.

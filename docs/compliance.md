# Compliance: what Polaris gives a SOC 2 or ISO 27001 audit

**Polaris is not certified against SOC 2, ISO 27001 or any other standard.** Neither
standard certifies software. A SOC 2 report and an ISO 27001 certificate are the result of
an audit of the organization that runs a system - its people, its processes and the tools
it uses. What Polaris can do is hold controls an auditor will ask about, and produce dated
evidence that they were in force.

This page maps Polaris's features to the areas those audits review. It names areas, not
control numbers: the official control lists are licensed documents and are not
reproduced or cited here. Your auditor maps these areas to the controls in your scope.

## The evidence screen

**Management > Evidence** (`/admin/evidence`, administrators only) reads the controls in
force from the database and settings and shows each with where it is set and who last
changed it according to the audit trail. **Export** writes the same facts, read at one
moment, as:

- a JSON file for tools, and
- a printable Markdown report,

both stamped with the time and the instance's address and build. The report quotes the
SHA-256 of the JSON, and the export itself is recorded in the audit trail
(`evidence.export`) with that hash, so a copy that turns up later can be checked against
the sealed trail.

The screen also lists what Polaris cannot see: whether the host's disks are encrypted,
where copies of keys are kept outside the instance, and the organization's own processes.

## Access control

- **Administrators** are a separate flag on an account, granted and withdrawn under
  Management > Users. Both are recorded (`user.promote`, `user.demote`). Polaris refuses
  to remove the last administrator.
- **Roles and policies** decide what each account, group and organization role may do
  (Management > Roles, Management > Policies).
- **Project access** gives a person a set of capabilities on one project, optionally for
  some environments only and until a date. **Project tokens** reach one project and
  nothing else.
- **Connected AI assistants**: a third-party MCP client (Claude, ChatGPT, Cursor, VS
  Code and others) reaches a person's own account over OAuth 2.1, scoped to the
  permissions they tick on Polaris's own consent screen and cut down live if they
  reconnect with fewer, or if the permissions are changed afterward from the
  assistant's own page. A connection can also be restricted to the address it was
  approved from, a chosen allow/deny list, or only while the person is signed in to
  Polaris, checked on every call and refresh. Connecting one, changing what it may
  do, changing where it may connect from, and a connection Polaris ends itself
  because a token was presented twice all raise the same security alert a new API
  key does (Account > AI assistants).
- **Firewall** rules sit in front of every service and in front of Polaris itself:
  managed rule packs, custom rules, address allow and deny lists, a required Polaris
  sign-in, SQL injection and cross-site scripting checks, and bans (Firewall).
- **Rate limits and security headers** are set per service (Service > Settings > Traffic
  protection, Security headers).

## Authentication

- **Second factor**: the instance can require one of every account, and chooses which
  factors count (Management > Security). It is on by default. The evidence reports how
  many active accounts have one, and which administrators do not.
- **Passkeys, authenticator apps, emailed codes and trusted devices** are set per account
  (My account > Security).
- **Passwords** have a minimum length. The setup, invitation and account recovery forms
  also refuse a password found in known breaches.
- **Sessions** last a fixed time and are renewed at most once a day. Each account can
  shorten its own sessions, lock when idle, tie sessions to the browser and system that
  opened them (on by default) or to their address, and require new sign-ins to be
  approved from an open session.
- **Step-up**: irreversible account actions ask for the second factor again at the
  moment of the act.
- **Stolen-session detection**: a session is ended, and its account told, when it shows
  proof of being in two places: an old copy of its rotating session cookie used after a
  newer one, or a change of operating system that no browser setting explains. A device
  key (kept non-extractable in the browser, or bound by the browser's own hardware where
  it supports Device Bound Session Credentials) that is missing or answers wrongly - gone
  because storage was cleared after a week unused or site data cleared, or carrying
  another account's value after a browser switches accounts - is never treated as theft:
  the session is asked for the second factor again and then enrolls a new key. Other
  signals - a private window, a new device or network, a changed browser
  fingerprint, use from two places at once - only raise a risk score that shortens the
  remembered-device pass and the step-up window, always within the security profile. How
  long the session itself lasts is set only by what the sign-in showed (a private window,
  a new or flagged device, a jump between countries) and by the account's, the
  organization's and the instance's limits, never by a change noticed while it is in use.
  None of these signals ends a session on its own. A session that reaches its time limit
  leaves an entry in the owner's activity. Every decision is recorded with its reasons in
  the audit trail and shown under My account > Security.

### Purpose of the session risk data

The session risk engine processes browser and device characteristics for one purpose
only: keeping an account's sessions in its owner's hands. That is a security measure
under the operator's legitimate interest, not tracking. What it keeps, and how:

- Per session, deleted with the session: the operating system the browser declared at
  sign-in, the generation of the rotating cookie, the device key's id (never the key),
  whether the browser reported a private window, a few recent addresses, the score and
  the reasons for it.
- The browser fingerprint (canvas, graphics, fonts, screen, time zone, client hints) is
  digested in the browser and stored only as a keyed HMAC-SHA-512, under a key derived
  from the instance's own secret, so the stored value cannot be matched to the device
  outside this instance.
- To recognize a sign-in as hardware it has already seen from another browser, the parts
  that stay put across browsers on one machine (graphics chip, installed fonts, screen,
  processor count, memory class, time zone, system, touch support, camera/microphone
  count) are digested the same way, hashed again per account, and compared only against
  the account's own devices - never sent anywhere else. What is kept is the hashed vector,
  the resulting confidence (0-100) and, above that confidence, which of the account's own
  devices it matches; never a decision on its own (docs/session-devices.md "Hardware
  lookalikes").
- Per account, the devices it has used, identified by the same keyed hash the session
  already records, with when they were first and last seen and whether one was flagged.
- The ad-blocker check is a local element on the page, shown to the person and never
  sent or stored. No other browser extension is probed for; the Polaris extension may
  vouch for itself with a signed statement.
- Nothing is sent to any third party. Keys are 256-bit and derived with HKDF-SHA-512;
  Device Bound Session Credentials use the algorithms that standard requires.

## Logging and monitoring

- **Audit trail** (Management > Activity): every meaningful action, who took it, from
  which session, with the address stored hashed. Entries are sealed into a keyed hash
  chain, so an entry edited, removed or inserted after sealing breaks the chain. The
  chain is checked daily and on demand, and the last result is shown with its time.
  Each entry reads as a sentence in the reader's language; the document behind it is
  redacted of secrets, keys and host paths and shown, under Technical details, only to
  an instance administrator - an organization's own history never carries it.
  Consecutive entries that are the same event collapse into one row with a count and
  a span on the screen; every one of them is still sealed into the chain and carried
  in full by an export.
- **Export** of the trail as CSV or JSON, narrowed by person, area and time, with the
  sentence alongside each entry's raw fields. The JSON opens with the chain head - the
  value to keep outside Polaris, since removing the newest entries is only caught
  against a copy of it. Every export is itself recorded.
- **Monitoring**: health checks on every service domain, and alarms on health, outages,
  resource spikes, full disks and network traffic (Watch > Alarms).

## Change management

- Configuration changes are recorded in the audit trail with the actor and what changed:
  the instance security policy, retention, firewall rules, edge settings, domains and
  certificates, variables and secrets, backup plans and destinations, administrator
  rights.
- **Deploys** are recorded per service with the commit they built, and reported back to
  the commit on GitHub.
- **Updates** to Polaris itself are installed from Management > Updates & settings, which
  shows the commit an update would install and whether it passed its checks.

## Encryption

- **Secrets at rest**: secret variables, runner secrets, backup source credentials,
  cloud provider credentials (Cloud servers) and the private keys of uploaded
  certificates are encrypted with the instance's master key, which is not stored in
  the database. Revealing a secret is recorded. The evidence counts secret variables stored
  encrypted and any that are not.
- **Backups**: every copy that leaves the thing it protects is encrypted with AES-256-GCM
  under a backup key, which can be kept elsewhere as a recovery key. Copies kept on the
  disk of the thing they protect are not encrypted, by design.
- **In transit**: service domains are served over HTTPS with a Let's Encrypt
  certificate, a certificate from the instance's own authority, or one you supply. The
  evidence counts domains served over plain HTTP.

## Backup and recovery

- **Backups** (Backups): databases, volumes, game worlds, mail servers and NAS paths,
  on a schedule or on demand, to one or more destinations, with retention by count, age
  and size. The evidence lists every protected item with its schedule, whether its newest
  copy is encrypted, its last good copy and its last result.
- **Restore** from any copy, recorded in the audit trail. Failed backups notify.

## Retention

- **Keeping records** (Management > Keeping records) sets how long notifications, the
  activity log and the audit log are kept. The audit log defaults to a year. Retention
  removes the oldest sealed entries only, and records where it cut so the chain stays
  verifiable.
- Retention changes are recorded (`retention.set`).

## What stays with the organization

An audit also covers what no software can show: access reviews, joiners and leavers,
security training, vendor management, incident response, physical security, where keys
and the chain head are kept offline, and the encryption of the machines Polaris runs on.
Polaris's evidence names these as outside its view rather than answering for them.

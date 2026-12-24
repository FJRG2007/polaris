# Settings

[Leer en español](settings.es.md) - [Back to the README](../../README.md)

Two kinds of settings: the deployment's, for whoever runs Polaris, and each
person's own account.

Every picture is the real interface drawn with made-up people and data, and
follows your light or dark setting. Phone-sized versions are in
[docs/assets/media](../assets/media).

## The deployment

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/settings-light-en-desktop.webp">
  <img src="../assets/media/settings-dark-en-desktop.webp" alt="The deployment's settings with an update ready to install">
</picture>

Updates install from the Update button, on a schedule you pick, or as soon as
one is published - from the published build, or built on this host. The page
shows where Polaris is reachable, its public pages for OAuth providers, the
seasonal themes, and a way to move everything to another machine in one
passphrase-sealed file.

## People and access

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/settings-users-light-en-desktop.webp">
  <img src="../assets/media/settings-users-dark-en-desktop.webp" alt="Every account with its roles, limits and two-step sign-in, and the invitations waiting">
</picture>

Every account in one list: its roles, whether it is an administrator, limited to
some countries or networks, suspended, or signed in with a second step, and when
and from where it was last seen. Invitations still waiting sit above it, and
each row opens the account's own record.

## Roles and permissions

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/settings-roles-light-en-desktop.webp">
  <img src="../assets/media/settings-roles-dark-en-desktop.webp" alt="The member role's permissions, ticked app by app">
</picture>

Everyone holds a role, and a role is a list of permissions, app by app: who
may delete files, run a mail server, op players on a game server or change
instance settings. The built-in roles (admin, member, viewer, guest) can be
rewritten, new ones added, and "View as" shows Polaris as somebody with that
role sees it. An app a role cannot use is not shown to them at all.

## Your account

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/account-security-light-en-desktop.webp">
  <img src="../assets/media/account-security-dark-en-desktop.webp" alt="Account security: password, two-factor methods, PIN and session limits">
</picture>

How you prove it is you, and how long a session stays open: password,
authenticator app, codes by email or WhatsApp, passkeys, backup codes, a quick
unlock PIN, trusted devices, sign-in with a connected account, idle lock and
session limits, and a successor for your organizations. The account also has
its profile, badges earned from activity across the apps, privacy,
notifications, sessions, API keys, the AI assistants that may act as you, a
way to paste the receipt off a message claiming to be from Polaris and learn
whether it really was, and a year in review at `/year`, shareable into a chat
and with a profile decoration of its own.

Access rules decide where and on what the account may be used: a country, a
saved address list, a browser, a time of day. A location rule can make an
exception for a VPN, so a trip abroad does not sign you out. Polaris decides
that from its own check of the address it sees (address reputation, under
Integrations), never from what your device says, and the stricter choice also
asks for a device the account already trusts: Polaris Desktop already signed in,
the Android app (it proves its session with a key kept on the phone), or a
browser remembered at two-step verification. Each time the exception lets a
session through, the activity log records it.

Polaris's own VPN never signs you out. While one of your devices is connected
to one of this instance's VPN servers, a session reaching Polaris through that
server keeps working: rules on the address, country or network stand aside,
and a session tied to its address stays tied to the one it had before you
connected, so turning the VPN off is not a move either. Polaris tells this from
its own records of its servers and of your connection, not from anything the
device says. That includes a server that sends traffic out through Tor: your
traffic to Polaris itself leaves that server directly, so Polaris sees the
server's address for it, while every other site still sees only Tor. A Tor
address proper is judged like any other. An administrator's limits still apply.

## Everything else is configurable too

Chat has [rules for the whole instance](chat.md#rules-for-the-whole-instance),
[settings per channel](chat.md#channel-settings) and
[your own privacy](chat.md#your-privacy); Mail has
[its own settings](mail.md#settings); Drive has
[storage limits](drive.md#storage-limits) and
[how far sharing can go](drive.md#how-far-sharing-can-go).

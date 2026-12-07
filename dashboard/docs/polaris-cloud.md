# Polaris Cloud

A free address, `<name>.onpolaris.app`, for an instance that has no domain of its
own: it follows the home's public address as it changes and carries a wildcard
certificate for everything under it. Opt-in, from **Admin > Domains > Remote
access**; nothing on this page makes a single call until an admin links the
instance, and unlinking puts everything back as it was.

| Name                                     | What answers                                      |
| ---------------------------------------- | ------------------------------------------------- |
| `<name>.onpolaris.app`                   | the dashboard                                     |
| `<app>.<name>.onpolaris.app`             | a deployed service (the "Polaris Cloud" zone)     |
| `<label>.mc.<name>.onpolaris.app`        | a Minecraft: Java server, port carried by SRV     |

There is no relay in this version: the name points at the home's public address,
so the router has to forward 80/443 (and each game server's port) the same way it
would for a domain of the operator's own.

## Nothing to configure

- The service's address is a constant in `lib/polaris-cloud/contract.ts`, never a
  setting: an install that is only updated from the Update button still knows
  where to go, and no `.env` key is involved.
- The instance's credential is an Ed25519 key pair made when the admin presses
  Link. The private key is sealed with the master key and kept in the database
  (`cloud.link`); the service only ever receives the public half. Every call after
  linking carries a short, single-use token signed with it (`client.ts`).
- It works on both editions. Everything runs in the dashboard container; hostd is
  not involved, and the host API version is unchanged.

## Linking

Authorization Code with PKCE, finished by polling (`service.ts`):

1. Link makes the key pair and a PKCE verifier, pushes the request (public key,
   code challenge, edition, a label) and opens the approval page the service
   returns.
2. The admin approves it there, signed in to their account, and picks one of the
   names assigned to that account (see below); with only one, it is used.
3. The one-time code comes back:
   - **by redirect** to `/api/admin/cloud/callback` when the dashboard is on a
     public https address (`redirectableOrigin`). The `state` sent with the request
     is checked before the code is exchanged, and the callback is admin-only;
   - **as a code to paste** into the card when the dashboard is on a LAN address,
     a `.local` name or plain http. The code is bound to this instance by the PKCE
     verifier only this instance holds.
4. The code and verifier are exchanged for the instance id and the name.

While the request waits, the card does not need the code at all: about every
three seconds it calls `pollCloudLinkAction`, which sends the stored request id
and the sealed verifier to `POST /link/token` once, server-side (RFC 8628
device-flow polling, `pollCloudLink`). The service answers 400
`authorization_pending` or `slow_down` with the seconds to wait (`interval`)
until the admin approves, then the same body the code exchange returns, and the
card switches to the linked view. It stops at the request's expiry, on
`access_denied` or `expired_token`, and when the card unmounts, and it pauses
while the tab is hidden. This works from any address - a LAN IP, plain http, a
`.local` name, approval on another device - because nothing has to come back to
the browser.

Typing the code stays as a fallback behind "Have a code?". A service too old to
poll answers 404 or 400 `invalidRequest`; the card then stops polling and opens
the code form, with no error shown. If the poll and a typed code race, the loser
gets `alreadyUsed` and the poll reports linked when the link is already stored.

A pending request lives ten minutes (`cloud.pending`). A code that can never work
again (expired, denied, used, `noAssignedName`) closes it, so the next try starts
clean.

## Names are assigned, not registered

Nobody picks a name at will. Whoever runs Polaris Cloud assigns a name to an
account; that account links its instance and the instance gets the name. The name
stays with the account after an unlink, so linking again gets it back.

An account with no assigned name gets `noAssignedName` from the service. The card
does not show the service's sentence for it: it says, in the reader's language,
that names are given out by whoever runs Polaris Cloud and to ask them to assign
one to the email they sign in with, then press Link again
(`domains.cloud.noAssignedName`). The same sentence is shown when the code came
back by redirect (`?cloud=unassigned`). Nothing on this side asks for a command,
a file or a setting.

## The contract, tested from both sides

`test/lib/polaris-cloud/fixtures/cloud-contract-examples.json` is a copy of the
request and answer examples the service publishes for every route this version
calls. `contract.test.ts` answers with them verbatim through a fake service and
checks both directions: every documented answer passes this version's schemas, and
every request this version sends has the documented shape. The service runs the same
file through its own routes, so a change on either side that breaks the other fails
a test there. When the service publishes new examples, copy the file again.

## Keeping the name pointed home

The `polaris-cloud` scheduled job runs every two minutes (`lib/cron/jobs.ts`,
leased). On an instance that is not linked it reads one setting and stops. On a
linked one (`runCloudPass`, rules in `schedule.ts`):

- **Push on change.** The public address is read from the echo services; when it
  differs from what the service last published, a heartbeat carrying it goes out
  at once. A failed read is not a change. Without a reading the heartbeat is sent
  without an address and the service takes the one the call came from.
- **Sparse keep-alive.** Otherwise a heartbeat only proves the instance is alive:
  every `max(service interval, 15 min)`, at most every 6 h, with +/-10% jitter so a
  fleet that restarted together after an update does not stay in step.
- **Backoff.** A failed call backs off exponentially from 30 s to 30 min with
  jitter, and the whole pass makes no call until it is over.
- **Revoked.** When the service answers that the credential was unlinked (from the
  account side), the loop stops, the name comes off the edge and the card offers
  Link again.

The card reads only what the last pass stored (`cloud.status`), so the screen never
waits on the service.

## Certificate

One wildcard, `*.<name>.onpolaris.app` plus the name itself, ordered by this
instance over DNS-01 (`certificate.ts`). The service publishes each challenge
answer at `_acme-challenge.<name>` for a few minutes and removes it by the id it
returned, so the two halves of a wildcard order never take each other's answer
away. The CSR and the private key never leave the machine, and app names never
reach the certificate transparency logs, since only the wildcard is issued.

It is the same order the deploy-base wildcard uses (`orderDns01Certificate`, one
ACME account) and is published the same way (`publishCertificateFiles`, through
`writeDynamicFile`) as `polaris-cloud.crt`, `.key` and `.yml`: only
`tls.certificates`, never a default, so it changes nothing for other names. Routes
keep their per-host resolver; the edge does not order a certificate for a name a
stored certificate already covers. Renewal is 30 days before expiry; a failed order
backs off from 1 h to a day, because Let's Encrypt limits failed validations.

Unlinking replaces `polaris-cloud.yml` with an empty routing file before deleting
the certificate and key, so the edge never reads a file pointing at nothing.

## The zone

The name is a deploy zone like any other as far as minting goes
(`CLOUD_ZONE_KEY` in `domain-zones.ts`), but it is not stored in `domain.zones`:
it is read from the link, so it exists exactly while the instance is linked and
leaves nothing behind in the operator's layout after an unlink. It is the default
zone only when the operator has no zone of their own. A hostname minted in it
needs no DNS record (the service answers every name under the instance) and no
certificate order of its own (the wildcard covers it). The dashboard route adds the
name to its hostnames while linked (`dashboardHosts`).

## Game servers

Minecraft: Java servers on this machine are sent as `{ label, port }` (`games.ts`):
the label is the first label of the name the server already has on the operator's
domain, else one derived from its name; the port is its published host port. The
list is sent whole, only when it changed, and capped at the Free plan's 20. A
server on a connected machine is not sent - the name points at this machine.

## Not done in this version

- The relay (for carrier-grade NAT, or for not publishing the home address) is a
  separate add-on and is not built here.
- Players reach a game server on its published port; routing several Java servers
  through one shared port under the cloud name is not wired up.
- None of this has run against the live service, real DNS or Let's Encrypt: the
  tests drive a fake service that checks what the real one checks (PKCE, token
  signatures) and answers with the service's published examples.

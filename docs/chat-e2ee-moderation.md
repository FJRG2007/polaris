# Moderation in end-to-end encrypted chat

Status: built 2026-11-30 (space rules, client-side enforcement, transparency
line). Verifiable reports of sealed messages predate this (see
`chat-e2ee-mls.md`, "Sealed reports"). A declared compliance member was
considered and not built; see "Decision".

## The problem

Sealed conversations (DMs, groups, private channels, invitation-only spaces)
are end-to-end encrypted with MLS: the server stores ciphertext and cannot read
it. Admins still want rules ("block these words", "no .exe files", "hide
links to this domain"). Public open-join channels are not sealed
(`lib/chat/e2ee/encryption-policy.ts`), so the server already sees and
moderates those (reports, bans, the instance moderation policy). The question
is the sealed ones, without weakening the guarantee that only participants
read a sealed message and without the escrow removed in VULN-0056.

## How others do it

| Product | What moderators can do with E2EE content | Source |
| --- | --- | --- |
| WhatsApp | No server scanning. A report sends the reported message and the four before it, already decrypted on the reporter's phone, as a new message to WhatsApp. Spam detection runs on metadata and behavior. | Press coverage of the 2021 ProPublica report and WhatsApp's answer: [Beebom](https://beebom.com/whatsapp-clarifies-spam-user-reports-do-not-undermine-end-to-end-encryption), [Gizmodo](https://gizmodo.com/whatsapp-moderators-can-read-your-messages-1847629241); [Meta, safer private messaging](https://about.fb.com/news/2021/12/metas-approach-to-safer-private-messaging/) |
| Facebook Messenger (Secret Conversations) | Message franking: each message carries a commitment the server signs on delivery, so a recipient's report can be verified as really sent, and a reporter cannot invent messages. Reporting is voluntary. Known weaknesses in the attachment franking (Dodis et al., "invisible salamanders"). | [Secret Conversations whitepaper](https://fr.slideshare.net/AlbertoSndel/secret-conversations-whitepaper1); [SoK: Content moderation in E2EE systems](https://arxiv.org/pdf/2208.11147) |
| Signal | Users report spam and block; no content goes to anyone without the user sending it. No admin rules. | Not re-checked this session (no source fetched) |
| Matrix / Element | Moderation bots (Mjolnir, Draupnir) share policy lists as room state and act on users and servers. Word-list protections only work where the bot can decrypt, and a user can withhold keys from the bot, which looks like an ordinary decryption error. Policy servers are for unencrypted rooms. | [Draupnir: encryption](https://the-draupnir-project.github.io/draupnir-documentation/concepts/encryption), [Draupnir: policy lists](https://the-draupnir-project.github.io/draupnir-documentation/concepts/policy-lists), [Introducing policy servers](https://matrix.org/blog/2025/04/introducing-policy-servers/), [Building a safer Matrix](https://matrix.org/blog/2025/02/building-a-safer-matrix/) |
| Wire legal hold | An admin-requested extra device is added to a subject's client list; the subject must accept, and everybody talking to them sees a red indicator. A deliberate trusted third party in the E2EE model. | [Wire docs: legal hold](https://docs.wire.com/latest/developer/reference/team/legalhold.html), [What is legal hold?](https://support.wire.com/hc/en-us/articles/360002018278-What-is-legal-hold) |
| Threema Work | Admin manages devices and app settings (MDM); no content moderation of chats. | Not re-checked this session |
| Microsoft Teams E2EE calls | E2EE is per one-to-one call; recording, transcription and other server features are unavailable while it is on. | Not re-checked this session |
| Slack EKM | Not E2EE: customer-held keys let the org revoke access by org, workspace, channel, time frame or file; Slack still processes content. | [Slack EKM](https://slack.com/blog/transformation/introduction-enterprise-key-management-for-security), [API docs](https://api.slack.com/enterprise-key-management) |
| Rocket.Chat | Encrypted rooms cannot be searched or audited by admins; bots cannot read them; reports exist but auditing means turning encryption off. | [E2E encryption](https://docs.rocket.chat/e2e-encryption), [Censorship and harmful content](https://docs.rocket.chat/customer-center/legal-center/law-enforcement/censorship-and-harmful-content), [Security overview](https://docs.rocket.chat/docs/security-overview) |
| Discord (not E2EE) | AutoMod: keyword rules (case-insensitive, wildcards), actions block with a custom message, alert to a mod channel, time out. The member sees a notice that AutoMod blocked the message. The UX model here. | [Discord AutoMod FAQ](https://support.discord.com/hc/en-us/articles/4421269296535), [Auto Moderation in Discord](https://discord.com/safety/auto-moderation-in-discord) |

Academic work:
- Message franking and its formal treatment: Grubbs, Lu, Ristenpart, "Message
  Franking via Committing AEAD" (CRYPTO 2017), and Dodis et al. (CRYPTO 2018)
  on fast message franking and the attachment attack, as summarized in the SoK
  above.
- Asymmetric message franking: Tyagi, Grubbs, Len, Miers, Ristenpart, CRYPTO
  2019 ([ePrint 2019/565](https://eprint.iacr.org/2019/565)) - reports
  verifiable by a moderator without the platform seeing sender identities, and
  deniable to everybody else.
- Surveys of client-side moderation: [Outside Looking In](https://arxiv.org/pdf/2202.04617),
  [Content Moderation for E2EE Messaging (Princeton)](https://www.cs.princeton.edu/~jrmayer/papers/Content_Moderation_for_End-to-End_Encrypted_Messaging.pdf).

What every E2EE product converges on: the server never scans; reports are
user-initiated and verifiable; any rule that runs on content runs on the
member's own device, and a modified client can skip it.

## Decision

1. **Space rules, enforced on each member's device** (built). An admin of a
   space writes rules in the channel settings ("Moderation rules"): words or
   phrases (Discord-style `*` wildcards, case and accents folded), a regular
   expression with safety limits, links (by domain, or any link), file types.
   Each rule has one action:
   - `block`: the sender's device refuses to send (also scheduled messages);
     a receiving device hides one that arrives anyway.
   - `warn`: the sender is asked "send anyway?"; nothing on receive.
   - `blur`: sent normally; receivers see "Hidden by the space rule X" with
     Show.
   - `report`: the sender is told that readers will be offered a report;
     receivers see it hidden with Show and a one-press Report that opens the
     existing verifiable report dialog.
2. **Signed record.** The rules are a JSON record (`v`, `spaceId`, `version`,
   `enabled`, `issuedAt`, `rules`) signed with the admin's account signing key
   (Ed25519, the key already in the key transparency log). The server checks
   the signature against the admin's published key, that the writer runs the
   space, and that the version only grows (compare-and-swap). Each member's
   device checks it again against the key log (`askLog` proofs) before applying
   anything, refuses an older version than one it already applied
   (rollback), and stops applying a record whose signer no longer runs the
   space. Stored in one settings row per space, removed with the space.
   Binding to the MLS group context was not used: it would mean changing the
   commit path in `mls-delivery`, which is under active work, and a space spans
   many groups.
3. **Transparency.** A line over the composer: "This space has moderation
   rules, checked on your device", with the list (names and actions, not the
   word lists). The channel settings show who signed the rules. A record the
   device could not check is said, not applied silently.
4. **Verifiable reports** (already built, 2026-11-25): the reporter's device
   hands over that one message's own key (`messageDisclosure`); the server
   verifies the sender device's signature over the stored ciphertext and that
   the disclosure opens exactly it (`lib/chat/e2ee/sealed-report.ts`). This is
   stronger than Messenger's franking for our setting: the message is
   sender-signed under a logged key and the disclosure opens nothing else.
5. **Why no silent auto-report.** A rule that makes a reader's device send
   plaintext to moderators by itself turns any rule into a tap: an admin who
   writes the pattern `.` reads every message in the space without being
   asked. That is escrow by another name, which VULN-0056 removed on purpose.
   So `report` hides the message and offers the report; a person presses it.
6. **Declared compliance member: not built.** A Wire-style legal hold or
   Element-style compliance bot is a reader added to every conversation on the
   organization's behalf. Even shown in the member list and announced, it gives
   administrators every sealed message of the people under it, which is exactly
   the access VULN-0056 says sealed chats must not grant ("an administrator
   could read the sealed chats of anybody in the organization"). Members of a
   DM cannot meaningfully refuse it except by leaving the organization. It
   would also need a service device added to every MLS group, which is the
   delivery code another track is changing. If the owner wants it later, the
   honest form is per conversation and consented by every participant, as its
   own track.

## Threat model

| Actor | Can | Cannot |
| --- | --- | --- |
| Server / operator | Withhold the record (members then apply nothing and keep the last checked copy); tell a device the signer is no longer an admin (rules stop applying). | Read sealed messages; forge or edit a record (signature checked against the logged key); serve an older record to a device that saw a newer one. |
| Space admin | Write rules that hide, warn or block messages in their space for honest clients; read a word list's matches only when a member reports. | Read messages through rules; make a device report on its own. |
| Member with a modified client | Skip every rule on send and receive. | Make a report say something the sender did not send. |
| Reporter | Report a message they can read, with the earlier context they choose. | Disclose any other message's key, or point a disclosure at another message. |

## Limits, plainly

- **A modified or old client bypasses client-side rules.** Rules are a
  courtesy honest devices enforce, not a guarantee. Reports and bans are what
  catch someone who bypasses them. Mobile and desktop apps do not run the rules
  yet; only the web chat (and the desktop app that loads it) does.
- Regex safety is a heuristic (substack's safe-regex idea: refuse quantified
  groups that hold a quantifier or alternation, and backreferences), plus a cap
  of 8,000 characters read per message. A pathological pattern of another
  shape can still be slow on the device that runs it.
- Whether the signer is an admin is the server's answer; the signature proves
  who signed, not their role.
- Rules apply to messages opened in a space's channel view (and its composer);
  threads opened in their own panel, DMs and groups have no space rules.
- An account key rotation (a later phase) invalidates existing records until
  an admin saves them again.
- The rules are visible to anybody who inspects their own device's storage,
  like every client-side filter.

## Code

- `apps/web/src/lib/chat/space-moderation-rules.ts`: schemas, signed bytes,
  matcher, regex safety, signature check.
- `apps/web/src/lib/chat/space-moderation.ts`: store (server).
- `apps/web/src/lib/chat/space-moderation-client.ts`: verification, cache,
  context, signing and publishing.
- `apps/web/src/lib/chat/e2ee/account-key-client.ts`: `signWithAccountKey`.
- `apps/web/src/app/(app)/chat/space-moderation-setting.tsx`: editor, list,
  composer line; wired into `channel-settings.tsx`, `channel-view.tsx`,
  `composer.tsx`, `message-list.tsx`.
- Tests: `apps/web/test/chat/e2ee/space-moderation.test.ts`.

Default: no record, nothing changes for anyone until an admin saves rules.

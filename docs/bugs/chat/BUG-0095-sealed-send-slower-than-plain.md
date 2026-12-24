# BUG-0095: A message in an end-to-end encrypted chat takes longer to send than in a normal one

- Area: Chat (sealed, MLS)
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

Sending in a sealed conversation felt slower than in a plain one: the message
sat with its clock longer before it counted as sent.

## Cause

The draft already showed at once, as a plain one does. What took longer was
the sealed send itself, which waited on several round trips one after the
other (`dashboard/apps/web/src/lib/chat/e2ee/mls-client.ts`, `sealCurrent` and
`reconcile`): the log (`events`), then the migrated history (`legacy-key-gaps`,
first send of every ten minutes), then the roster (`roster`, its pages one by
one), then the message (`send-sealed`). A message with a link waited up to 3 s
for its card before any of that started (`sealed-chat.ts`,
`sendSealedMessage`), and after a minute idle the conversation's sealing was
asked again before the send (`sealingIn`).

## Changed

- The roster is asked beside the log; its answer is used only when the
  catch-up left the group at the same group and epoch, otherwise asked again.
  Its pages go at once.
- The migrated history is passed on beside the message, not ahead of it (best
  effort, no group state).
- The link card is asked beside opening the device and the catch-up; the
  content is sealed only once the group is current.
- A sealing answer past its minute that says "seal" is used while it is asked
  again; an answer that sends in the clear is always asked again first.

Measured (`mls-delivery.test.ts`, "sends a sealed message in two round trips"):
round trips in a row per send went from 4 (first) / 3 (later) to 2 / 2.

## Not verified

Not run in a browser between two real devices, nor against PostgreSQL.

## If it comes back

The network panel for one send: which `/api/e2ee/mls` ops ran and whether any
waited on another.

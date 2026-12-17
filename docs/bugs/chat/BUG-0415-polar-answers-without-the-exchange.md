# BUG-0415: Polar answers a reply as if the exchange had just started

- Area: Chat; Polar
- Status: Fixed, watching
- Reported: 2026-12-17 (owner)
- Where: `dashboard/apps/web/src/lib/chat/polar-mention.ts` (`replyChain`,
  `earlierTurns`, `mentionPrompt`), `dashboard/apps/web/src/lib/polar/mention-answer.ts`
  (`turnInput`)

## Seen

"@polar que tal?" was answered. Replying to that answer with "bien aqui pasando
el rato" got another greeting ("Hola Ana, que bueno! ... En que mas puedo
ayudarte?") instead of a continuation: Polar did not seem to have read the
message it was replying to or the exchange it was part of.

## Cause

- The model received one flat prompt: the last 20 messages of the conversation
  as `Name: text` lines, the single message replied to, and the question. Its
  own earlier answers were only lines in that block, never its turns, and a
  reply chain longer than one hop, or an exchange further back than 20 messages
  in a busy conversation, was not read at all.
- The system prompt told it to answer small talk "in kind" with a short friendly
  reply, which with the earlier answer buried in a data block read as a new
  greeting.

## Changed

- The reply chain is walked from the message replied to, up to 12 messages and
  12,000 characters, and given to the model as earlier turns: Polar's own answers
  as assistant turns, what people wrote as user turns fenced as
  `<message from="name">` data. The system prompt says to continue that exchange.
- The message replied to is still quoted in `<replied_to>`, and the messages of
  the chain are not repeated in the `<conversation>` window of recent messages.
- Every message of the chain is read under the same rule as the window: this
  conversation only, not deleted, not from before the asker cleared it, not
  hidden by them, never a sealed row. A sealed or privacy-shielded conversation
  still reaches Polar not at all, as before (BUG-0079). Polar's own "I couldn't
  answer" lines with a button are left out of the turns; one that is itself the
  message replied to is still quoted in `<replied_to>`.
- Reply to Polar still asks it: `repliesToPolar` checks the quoted message is
  Polar's, in the same conversation and not deleted.

## Verified

- Vitest: `apps/web/test/chat/polar-mention.test.ts` ("Polar in an exchange it is
  part of") builds the model input for the two-turn exchange above and fails
  without the change (the input was one `prompt` with no turns); it also covers a
  longer chain with a skipped failure line and the read filter.
- Not tried with a live model: whether a given model now stops greeting depends
  on the model; what it receives is what is asserted.

## Kept from happening again

- A conversation with the assistant is sent as turns, never flattened into one
  prompt: the assistant's own earlier words are `assistant` messages.
- The test feeds the exact two-turn exchange and asserts on the model input, so
  dropping the chain fails it.

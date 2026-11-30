# BUG-0163: A reply in an end-to-end encrypted chat quoted "attachment" instead of the message it answers

- Area: Chat (end-to-end encryption, replies)
- Status: Fixed, watching
- Reported: 2026-11-30

## Seen

In a sealed (MLS) direct message or group, a reply showed its quote line as
"Javier attachment" for a message that was only text. The two-browser test's
reply case failed on it in every run ("the reply quotes the message it
answers").

## Cause

The quote line is built on the server (`quoteViewOf`,
`dashboard/apps/web/src/lib/chat/messages.ts`) from the quoted message's body.
A sealed message's stored body is empty - only the devices in the
conversation can read it - so the excerpt was empty, and the page draws an
empty excerpt as "attachment" (`QuoteLine`, `message-list.tsx`).
`withOpened` filled in each sealed row's own words, but never the quote of
one.

## Changed

- The server marks a quote of a sealed message `sealed: true` (it now reads
  the quoted row's `e2eeEpoch`), still sending the excerpt empty.
- The reader's page fills the excerpt from the quoted message as it opened it
  (`openedQuote`, `dashboard/apps/web/src/app/(app)/chat/opened-sealed.ts`):
  the version in the list when the quoted message is loaded, otherwise the
  quoted message is opened on its own for the quote (`unopened` asks for it).
  Until it opens the quote stays as it came.
- The quote line is wrapped in a `data-message-quote` marker with no box of
  its own, so the two-browser test can tell a message that says some words
  from a reply that only quotes them.

## Verified

- `test/chat/e2ee/sealed-quotes.test.ts`: the excerpt is filled from the
  opened quoted message (its edited version when listed), left empty until it
  opens, asked for when not loaded, and a plain quote is untouched.
- The two-browser reply case (`test/e2e/chat-e2ee/sealed-chat.e2e.ts`) in the
  direct-message and group passes.

# BUG-0459: link previews stop showing in end-to-end encrypted conversations

- Area: Chat; link cards
- Status: Fixed, not exercised in a browser
- Reported: 2026-12-25 (owner)
- Where: `dashboard/apps/web/src/lib/chat/e2ee/sealed-chat.ts` (`linkCardFor`),
  `dashboard/apps/web/src/app/(app)/chat/opened-sealed.ts` (`withOpened`)

## Seen

TikTok share links showed no preview, although
the server had looked the address up and its cover answered 200.

## Cause

Once a conversation is sealed, its card only comes from inside the seal, and:

- The sealed card carried no picture by design, so a video was an empty box with
  a play button, and an article lost its image.
- A card not ready within 3 s was left out for good. A short link's first lookup
  follows the redirect and reads both the page and oEmbed, and a sealed send has
  no earlier warm-up.
- A sealed row has no `link` from the server, so a message without a card did not
  even get the player its own address gives.

## Changed

- The sender seals a small copy of the cover (`linkImage`, `card-picture.ts`);
  readers draw it from the seal and ask the server nothing.
- The send waits up to 5 s for card and picture.
- A sealed message without a card offers its address's player where previews are
  on (`sealedPreviews`).

## Not fixed

Messages already sealed without a card or picture stay that way. A reader asking
the server for one would tell it which link each reader holds, which
`docs/chat-e2ee-mls.md` ("Sealed link cards") rules out. A short link among
them stays a plain link; editing the link or sending it again makes a new card.

## Verify

`test/chat/e2ee/sealed-link-cards.test.ts`. In a browser: send a TikTok short
link in an encrypted conversation and check the cover and player on both sides.

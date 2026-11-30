# BUG-0139: A new account's encryption key was lost when the page moved on during sign-in

- Area: Chat (end-to-end encryption)
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: encrypted chats "do not work"; the two-browser CI run showed a newly signed-in account stuck on "Waiting for this message")

## Seen

An account signing in for the first time, then opening a sealed conversation
straight away, showed every earlier message as "Waiting for this message"
forever. The other member's browser did seal the conversation's keys to the
new account, and nothing on either screen said anything was wrong. Run
46333322535 (and 46406496055, 46406505755) of "Chat E2EE in two browsers"
failed scenario 2 this way.

## Cause

The account's first key is made in the browser after a password sign-in, in
the background, so the redirect never waits for it (`settleAfterPassword`).
`createFirstKey` published the key's public half and only kept the key on this
browser once the server answered. When the page navigated first - the person
opening a conversation right after signing in - the request still reached the
server, which published the key, but the answer never came back: no browser
held the private half. Every history key then sealed to the account opened
with a key nobody had, and the device never asked for them again because it
held no account key at all (`findHistoryKey` returns null without one).

Main's merge c1547432a1..7b79ca5285 did not touch chat; it only made the
sign-in page slower to unload, so the race that was always there started to
lose every time in CI.

## Changed

- `dashboard/apps/web/src/lib/chat/e2ee/account-key-client.ts`: the first key
  is kept under its own device lock slot (`firstKeySlot`) before it is
  published; once the account's published key is that one, any later call
  (`fromDevice`) promotes it to the device lock, as a rotation's next
  generation already was. A refused publish (another sign-in won) drops it.
- `dashboard/apps/web/src/lib/account-switch.ts`: signing out of one account
  also forgets that slot and a rotation's waiting one.

## Verified

- `dashboard/apps/web/test/chat/e2ee/account-key-client.test.ts`: a publish
  whose answer is lost leaves the key on this browser, and the next page holds
  the published key; a refused publish leaves nothing behind.
- "Chat E2EE in two browsers", scenario 2, green on the fix (run id in the
  commit that lands it).

# BUG-0224: The two-browser E2EE check failed on the sealed-against-plain timing at random

- Area: Chat (sealed); CI
- Status: Fixed, watching (reopened 2026-12-04, fixed again 2026-12-05)
- Reported: 2026-12-01 (CI on main)

## Seen

"Chat E2EE in two browsers" failed on main with `sealed 1467 ms against plain
1153 ms: expected 314 to be less than or equal to 300`
(`sealed-chat.e2e.ts`, scenario 1). Nothing about sealed sending had changed.

## Cause

The check compared the median of five sealed sends with the median of five
plain ones, every plain send first, against a fixed 300 ms.

The 26 most recent runs of the workflow show why that cannot hold. The time
from Send to the other side seeing the message comes in steps: about 1.0 s or
about 1.5 s, rarely between, in plain chats as much as in sealed ones (plain
samples like `1514, 991, 994, 1497, 1017`). A median of five moves by a whole
step when one more send lands on the slow one, and 300 ms is under one step.
The difference of the medians ranged from -540 to +500 ms across those runs,
on the same code. Taking all the plain sends and then all the sealed ones also
put any slower stretch of the shared runner on one side only: one run had all
five sealed sends on the slow step (`1526, 1577, 1533, 1551, 1570`).

## Changed

`apps/web/test/e2e/chat-e2ee/sealed-chat.e2e.ts`, scenario 1:

- Three turns per chat, plain then sealed, three timed sends in each (nine
  per chat instead of five), moving between the two through the conversation
  list so nothing is loaded again (`support/session.ts`, `switchChat`). A
  slower stretch of the runner falls on both sides. The first send after each
  move is timed and reported but not compared (see below).
- The budget is 500 ms or half the plain median, whichever is more. Not finer
  than the step the delivery path itself has; relative because a slower runner
  stretches both sides. It still fails a sealed send that waits on extra
  seconds again (the link-card wait of BUG-0095 was up to 3 s).
- `.github/workflows/chat-e2ee-e2e.yml`: the default for the hand-run input and
  the fallback are 500.

The exact cost of a sealed send, how many round trips in a row it waits on, is
held to by `test/chat/e2ee/mls-delivery.test.ts` ("sends a sealed message in
two round trips"), which has no runner noise in it (see BUG-0225). This check
is the coarse guard on what a person feels.

## Verified

Against the medians of the 26 recent runs (old sampling): the 300 ms budget
fails 5 of them; the new budget fails none, the closest being `sealed 1517 ms
against plain 1017 ms` (500 against 508). That run is one where a whole block
sat on the slow step, which the turns are there to break up. The two-browser
workflow on the pull request runs the new sampling.

## Found on the way

The first try of this change alternated plain and sealed on every send. It
failed on the pull request twice (`sealed 1792 ms against plain 1144 ms`), and
the samples showed why: a sealed send right after moving into the sealed
conversation took about 2.0 s (`2030, 2835, 2041, 1792, 2026`), and one sent
when it was already open about 1.0 s (`969, 1099, 1039, 995`); plain did not
change. So the first sealed message after opening a conversation costs about a
second more than the ones after it. That is a real wait a person has, and it
is not what this check compares, so it is now reported beside the timings
("first after moving to it") and left open here.

## Not verified

- Where the extra second on the first sealed send after opening the
  conversation goes (sender or receiver side).
- Why delivery comes in half-second steps at all. It is the same for plain and
  sealed messages, so it is not part of this check, but it is half a second a
  person waits on some messages.

## If it comes back

The run's step summary: both sample lists, the first send after each move, and
the budget used.

## Came back (2026-12-04)

Main run 47432411044 on 104f4710c4 failed with `sealed 1618 ms against plain
1066 ms` (552 against a budget of 533). The sealed overhead in the main runs
before it was 366, 438, 417, 543, 589, 458 and 346 ms against budgets of 560,
537, 500, 565, 624, 667 and 500 ms, so 552 is inside the usual spread. What
failed is the budget: it follows the plain median, and this run's plain median
was low. The failed job was rerun. The fix that holds is a budget that does
not move with how fast plain happened to be on the runner, or less sealed
overhead; neither is done yet.

## Came back again, and fixed in the product (2026-12-05)

Main kept failing on the same check: sealed overhead of 552 ms against a
budget of 533, 682 against 600, and 656 against 572 (run 47446890254). The
overhead, not only the budget, sat at the edge. With #1371 every timed send records
the requests both pages made while it was on its way, so the overhead could
be taken apart instead of argued about.

### Where the time goes

From the two main runs that carry the request trace, 47460684904 and
47463041288 (attempt 1): 18 plain and 18 sealed timed sends, the first send
after each move left out as the check leaves it out. Times are medians, in ms
after Send.

| Step | plain | sealed | sealed minus plain |
| --- | --- | --- | --- |
| Send pressed to the first request | 130 | 132 | +2 |
| Catch-up before sealing: `mls:events` and `mls:roster`, side by side | - | 531 (342 to 1412) | +531 |
| Encrypting and signing in the browser | - | 2 (0 to 11) | +2 |
| The store request (`POST /api/chat/send`, `mls:send-sealed`) | 576 | 398 | -178 |
| Stored to on the other screen (its history fetch, opening the seal, drawing) | 388 | 403 | +15 |
| Send to visible, whole | 1123 | 1476 | +353 |

Per run the medians gave 471 and 541 ms of overhead. The receiving side
costs nothing measurable (+15 ms, opening included); encrypting costs 2 ms;
there is no key lookup on the way, the history key is already held. The
overhead is one serial round trip: `sendSealed` read the group's log and
asked the roster (`events` and `roster`, in parallel since BUG-0095) and only
then sent the message, on every send, while a plain send is one request. On
the shared runner one more request in a row costs 350 to 1,400 ms, which is
why the overhead swung across the budget from run to run.

### Cause

The catch-up is there so a message is never sealed in an epoch the group has
left, or to a group still holding somebody who left. But in a conversation
where nothing changed it finds nothing, and every send paid a whole round
trip to learn that.

### Changed

- `apps/web/src/lib/chat/e2ee/mls-client.ts`: once a catch-up before a send
  has left nothing for the roster to do (nobody to take out, nobody left out
  past the tree's headroom, no add that failed), the conversation is marked
  settled. The next send there seals at once and sends `send-sealed` with
  `current`, this copy's roster (the accounts and devices `roster` takes, one
  page at most). Refused with `staleEpoch` or `rosterChanged`, it catches up
  and seals again the long way, with the same message id. Any other failure
  is the send's failure, as before.
- `apps/web/src/lib/chat/e2ee/mls-handler.ts`: `send-sealed` with `current`
  stores the message only when its epoch is the group's current epoch and the
  same roster answer `roster` gives (`rosterOf`, now shared by both) is empty:
  nobody departed, nobody joinable, no retired device. The roster answer was
  always the server's word, so checking it there trusts the server no more
  than the catch-up did. `schemas.ts` takes the field; `mls-delivery.ts` has
  `groupEpoch`.
- `docs/chat-e2ee-mls.md` says the same.

So a sealed send is one round trip while nothing changes in the conversation,
like a plain one, and two (or three, when the fast try is refused) right after
somebody joins or leaves. The budget in the browser check is unchanged: with
the round trip gone it no longer sits at the edge of the spread.

### Verified

- `test/chat/e2ee/mls-delivery.test.ts` with the Node binding built:
  "sends a sealed message in two round trips the first time ... and one
  after" (the first send `events` + `roster`, then `send-sealed`; every later
  one only `send-sealed`, depth 1, a link card included); the catch-up that
  moved the group now starts with a refused fast send and still lets the
  newcomer read; a new case, "refuses a send that skipped the catch-up once
  somebody left, and seals it again without them" (`rosterChanged` from the
  route, a new epoch, and the departed device cannot open the message).

### Not verified

- The two-browser workflow on the pull request is what measures the new
  overhead on the runner; it had not run when this was written.
- The first sealed send after moving into a conversation still takes about a
  second more than the ones after it (`POST /api/e2ee/keys`, `key-log` and a
  server action run before its catch-up in the trace). Not part of this fix.

# BUG-0224: The two-browser E2EE check failed on the sealed-against-plain timing at random

- Area: Chat (sealed); CI
- Status: Fixed, watching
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

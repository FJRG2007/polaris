# BUG-0430: "MyInstants didn't send that sound" with no cause to trace

- Area: Chat; soundboard
- Status: Fixed, watching
- Reported: 2026-12-19 (owner)
- Where: `dashboard/apps/web/src/lib/chat/myinstants-client.ts` (`get`, `getJson`),
  `dashboard/apps/web/src/lib/chat/soundboard-service.ts` (`myInstantsPlay`)

## Seen

Playing a MyInstants result in a call answered "MyInstants didn't send that
sound. Try another." (`errors.myInstantsUnavailable`).

## Cause

- MyInstants' official API (`/api/v1/instants/`) now answers 401 "Authentication
  credentials were not provided" to every request without a key. The client
  already fell back to the public pages, so every search and play paid one
  wasted round trip first.
- Every failure was swallowed into `unavailable` with nothing logged, so the
  owner's failure could not be traced. From lirio-0's web container, through the
  same undici dispatcher and headers, the search page, instant pages and sound
  files all answered 200; 40 of 40 popular and searched sounds fetched end to end
  through the real client. The original failure did not reproduce and is taken
  as transient on MyInstants' side.

## Changed

- A 401/403 from the API on a keyless request leaves the API alone for an hour;
  the pages answer directly. A connected key is still always tried.
- A failed request or a non-OK page answer is logged server-side with the path
  and status (no reader data), and an unexpected play error is logged too.

## Verify

`test/chat/soundboard/myinstants-client.test.ts` ("stops asking the API once it
refuses keyless requests"). If it recurs, the web container's log names the
MyInstants path and status.

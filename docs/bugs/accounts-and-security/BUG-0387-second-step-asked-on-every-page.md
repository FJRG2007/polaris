# BUG-0387: The second step was asked again on every page

- Area: Auth (session risk)
- Status: Fixed, watching
- Where: `dashboard/apps/web/src/lib/session-risk/engine.ts` (`deviceKeyLost`)
- Reported: 2026-12-13, by the owner ("no deja de pedirme esto todo el rato no me deja usar polaris", "cada redireccion me lo pide")

## What happened

Right after the stolen-session detection shipped (#1586), signed-in people got
"This app no longer has the key that recognized it. Confirm it is you to keep
going." on every navigation and redirect. Answering it did not help: the next
page asked again. Nobody could use Polaris, in the browser or the desktop app.

## Why

A session is bound to three things the client must keep presenting: a device
key, a rotating cookie, and (on browsers that support it) a DBSC cookie. When
one of them stopped arriving, `deviceKeyLost` treated it as "the key was
wiped", unbound the session and called `askSessionAgain`, which set a second
step on the session. The client then enrolled or rotated again, the next
request did not carry the new value in time (or a client never keeps it, as
the desktop app's webview did with the rotating cookie on redirects), and the
cycle repeated on every request. Tests covered each signal once, never the
same session over several navigations, and the change was never run in a real
browser or the desktop app before it was merged.

## Fix

- `deviceKeyLost` no longer asks for the second step. A missing key, rotor or
  DBSC cookie only unbinds the session, the client enrolls again, and the
  raised score still feeds the risk level. A wrong key or a reused rotor still
  ends the session as before.
- The affected install was unblocked by hand until the fix reached it: the
  owed step was cleared and the session bindings switched off.
- `test/auth/session-risk/judge-and-proof.test.ts` now asserts that none of
  the three lost signals asks for a step.

## Still open

Why the desktop app and browsers lose the rotating cookie across redirects
has to be found before the second step may be asked again for a lost key.

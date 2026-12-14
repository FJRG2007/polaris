# BUG-0391: Polar and the search did nothing while connected to a remote desktop

- Area: Remote desktops; Desktop
- Status: Fixed, watching
- Reported: 2026-12-14
- Where: `dashboard/apps/remote-desktops/src/screens/polaris-keys.ts`,
  `dashboard/apps/remote-desktops/src/screens/session-screen.tsx`,
  `clients/desktop/src/main/keyboard-hook.ts`,
  `clients/desktop/src/main/keyboard-capture-ipc.ts`

## Seen

Ctrl/Cmd+J and the search's keys (Alt+Space, Ctrl/Cmd+K, or whatever a person
rebound them to) did nothing while a Remote desktops session was open and in
front. In the desktop app, the launcher's own Alt+Space did nothing either.

## Cause

Both session clients take the keyboard for the remote computer: the VNC
client listens on its canvas and stops every key there before anything above
it hears one, and the RDP client listens on the window and sends every key it
sees while it has focus. Neither leaves room for a key meant for Polaris
itself.

In the desktop app the low-level Windows keyboard hook that forwards keys to
the remote computer took every chord with Ctrl, Win or a handled Alt
combination, with no exception for a chord the app itself already held
system-wide through `globalShortcut` - the launcher's Alt+Space among them.

## Changed

- `polaris-keys.ts` (new): a capture listener on the session screen's window,
  ahead of either client. A press inside the session frame that is Polar's
  toggle (gated on `usePolarAllowed`, newly exposed to the app through
  `hostUi.polar.usePolarAllowed`, host API 1.22) or one of the shell's global
  shortcuts (`core.allShortcuts()`, scope `global`) is stopped, the modifiers
  the remote computer already heard pressed are released on it, the session's
  focus and full screen are let go, and the same press is replayed on the page
  so the shell's own listeners answer it normally. A key pressed outside the
  session frame, or any key for an account without Polar access, is left
  alone.
- `session-screen.tsx` wires `usePolarisKeysOverSession` with `send` as the
  release callback.
- `keyboard-hook.ts`'s hook script now tracks Shift too and refuses to take a
  Ctrl/Alt/Shift chord that `Kept` lists, unless Win is also held. `keep`
  (sent over the same stdin channel as `on`/`off`) replaces the list.
  `keptChords` turns `globalShortcut.isRegistered` into that list for the keys
  the hook can otherwise take (Space, Esc, F4, with Ctrl/Alt/Shift) - true only
  for a chord this app holds, so one another program holds stays the
  session's.
- `keyboard-capture-ipc.ts` reads the kept chords again on every `hookOn`,
  since the launcher's key, a call's keys and command keys come and go while
  the window stays open.
- Host API raised to 1.22 for the new `polar.usePolarAllowed` client service;
  `remote-desktops`'s manifest declares it.

## Verified

- `clients/desktop/test/main/keyboard-hook.test.ts`: `keptChords` turns held
  accelerators into the hook's chord codes and empties on none; `keep` sends
  the chords, dropping anything out of range; the embedded hook source refuses
  a kept chord unless Win is held.
- `dashboard/apps/web/test/remote-desktops/polaris-keys.test.tsx`: Ctrl+J
  reaches Polar past a client that stops every key on its canvas; Alt+Space
  reaches the search past a client that sends whatever has focus; a modifier
  the remote computer already heard is released before the session lets go;
  an account without Polar leaves Ctrl+J to the remote computer; a key
  pressed outside the session frame is untouched.
- `dashboard/apps/web/test/build/app-host-contract.test.ts` covers the new
  `polar.usePolarAllowed` client entry.

Not verified: a real RDP or VNC session, or the desktop app's launcher,
against a running Polaris instance.

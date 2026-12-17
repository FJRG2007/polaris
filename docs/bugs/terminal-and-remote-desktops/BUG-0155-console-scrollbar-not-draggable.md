# BUG-0155: The game server console scrolled with the wheel, but its scrollbar could not be dragged

- Area: Consoles (game servers, Deploy terminal, shared terminals)
- Status: Fixed
- Reported: 2026-11-30 (owner: in the Game servers console the mouse wheel scrolls, but the scrollbar thumb cannot be dragged)

## Seen

In the console of a game server, the scrollbar was drawn and moved with the
wheel, but pressing and dragging its thumb did nothing.

## Cause

- Every terminal-style console (game server console, Deploy service terminal,
  terminals shared from the desktop) is the one `TerminalView`
  (`apps/web/src/app/(app)/apps/deploy/terminal-view.tsx`), built on xterm.js.
- xterm's fit addon sizes the terminal from the computed `width` of the element
  the terminal was opened in, and subtracts only the padding of xterm's own
  element. The mount carried `p-2`, and with `box-sizing: border-box` its
  computed width includes that padding, so the terminal got columns for 16px
  more than its box had.
- xterm draws its screen above its scrolling viewport. The extra columns put
  the screen over the viewport's scrollbar: wheel events still reached the
  viewport, a press on the thumb landed on the screen.
- Measured in headless Chrome: `elementFromPoint` on the thumb returned an
  xterm screen element, and a 120px drag moved `scrollTop` by 0. After the fix
  it returns `.xterm-viewport`, and the same drag scrolls by about 1600px.

## Changed

- `terminal-view.tsx`: the padding and background moved to a box around the
  mount; the mount itself is unpadded, so the fitted screen stops at the
  scrollbar. Fixes every console built on `TerminalView` at once.
- `lib/use-follow-bottom.ts` (the follow rule of `LogViewer`, used by Deploy
  logs, update logs, app service logs and now container logs): a pointer held
  on the scrolling region (a press on its scrollbar) pauses following until it
  is released; released still on the tail, it catches up.
- Container logs (`apps/containers/[containerId]/container-view.tsx`) moved
  from a plain `<pre>` onto `LogViewer`.

## Verified

- Headless Chrome harness (esbuild bundle of the real components with the
  app's Tailwind output): thumb drag scrolls the terminal and the log viewer;
  output written while scrolled up leaves the position alone; wheel back to the
  bottom resumes following; holding the log viewer's thumb while lines arrive
  keeps it still, and release on the tail catches up.
- `test/terminal/terminal-view.test.tsx` (the terminal opens in an unpadded
  box) and `test/components/log-follow.test.tsx` (held thumb, drag off the
  tail) fail on the old code and pass on the new.

## Not verified

- A live game server console over the deploy WebSocket (no container on the
  development machine).

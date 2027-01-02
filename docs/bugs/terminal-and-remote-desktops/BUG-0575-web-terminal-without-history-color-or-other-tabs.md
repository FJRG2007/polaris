# BUG-0575: A terminal opened from the web shows half of it, without color, and the other tabs take no keys

- Area: Terminals; web viewer
- Status: Fixed, not exercised against a released terminal
- Reported: 2027-01-02 (owner)
- Where: `clients/terminal/app/src/terminal/relay_screen.rs`,
  `clients/terminal/app/src/local_control/relay.rs`,
  `dashboard/apps/web/terminal-relay.mjs`,
  `dashboard/apps/web/src/app/(app)/terminals/terminal-viewer.tsx`

## Seen

- On connecting: no command history, and a program already running (a coding
  agent, an editor) was not there.
- Leaving and coming back turned everything black and white.
- The cursor sat far to the right of what was typed.
- "Tab 2" refused every key with "Could not reach the terminal", until somebody
  opened that tab on the computer.
- A tab opened or closed there showed only after reloading, named "Tab 1, pane 1".

## Cause

- The terminal sent the text of its last two blocks, with no styles and no cursor
  position, then the PTY's own bytes. A block is a grid of its own, so those
  bytes count rows from the block's first one, and the web drew them at its own
  size, from the top of a screen that held other blocks.
- The relay asked for a pane only on its first watcher; the next got no screen.
- Keys named only the pane. The terminal looked for it in the tab on its screen.
- The list of panes was read once, and it carried no titles.

## Fix

- The terminal draws the pane for its watchers from its own model: size, the
  whole history with colors, the running program, the cursor, then what changes.
- The web takes the pane's size and shrinks the text to fit; the relay asks for
  the pane again for each new watcher.
- Keys name the window and tab too, and the terminal finds a pane's tab itself.
- The list is asked for every 3 s while the screen is visible, with the titles
  the terminal shows.

An older terminal keeps sending bytes as before; only the keys, the live list and
the second watcher improve with it.

## Verified

Unit tests: `relay_screen_tests.rs`, `test/terminal/relay.test.ts`,
`viewer-reconnect.test.tsx`, `terminal-view.test.tsx`. Not seen on a real
computer yet.

## If it comes back

Whether the first `output` frame after `attach` starts with `CSI 8 ;`. If it does
not, that terminal is older than this fix.

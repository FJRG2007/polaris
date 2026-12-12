# A long agent session redraws the window on every tool call

**Symptom.** Claude Code running with many subagents, for hours, makes the whole window sluggish:
typing, scrolling and switching panes lag behind, more so the longer the session runs and the more
panes hold an agent.

## Cause

Several things scale with how much an agent does, not with what changes on screen.

**Every tool call re-rendered the workspace.** The Claude Code plugin reports `ToolComplete` after
every tool call, and `CLIAgentSessionsModel` turned each into `SessionUpdated`. The terminal view
answered with `update_pane_configuration` (pane title, overflow menu, header, agent header), the
workspace re-rendered its tab bar, and the right panel recomputed which terminal a review goes to -
for an event that, unless the plugin sent a new prompt or reply, changed none of it. A subagent
fan-out runs hundreds of tool calls a minute.

**Every title write re-rendered the pane header.** Claude Code animates the OSC title on every
spinner frame. Each one went through `update_pane_configuration`, even while the CLI agent's own
text heads the pane and the terminal title cannot show at all.

**A block filter on a capped block reran on every wakeup.** `maybe_refilter_lines` reran the whole
filter whenever the block had ever been truncated, so once agent output passed the block's line
cap, every byte of output - and every wakeup with none - rescanned the full block.

**`on-stop` read the whole transcript.** The plugin's `transcript_tail` streamed the entire JSONL
transcript at the end of every turn. A session with subagents writes hundreds of MB.

**The log grew without bound within a run.** In-session rotation existed in `pterm_logging` but
the app never turned it on.

## Fix

- `SessionUpdated` carries `context_changed`; the terminal and workspace views react only when it
  is true, and the right panel only to `Started`/`Ended`, the only events that change whether a
  terminal has an agent. `CLIAgentSessionContext` derives `PartialEq` for the comparison.
- A title event that repeats the current title, or arrives while a CLI agent's text heads the pane,
  stores the title without touching the pane header. `Ended` still refreshes it, so the terminal
  title is back the moment the agent leaves.
- `BlockGrid` remembers the truncated-row count the filter last ran against and reruns it only when
  that count moves.
- `transcript_tail` reads the last 4 MiB and parses each line on its own, skipping the cut first
  line, meta lines and sidechain (subagent) lines; the whole file is read only when the last real
  prompt lies further back than that.
- The main process log rotates in-session at 64 MiB.

## Measurements

`transcript_tail` on a 56 MB transcript (200,000 tool-result lines, prompt at the end): 0.71 s
before, 0.09 s after. The cost no longer grows with the session.

The rendering changes have not been profiled in the GUI on this machine (no display). What they
remove is countable: one `update_pane_configuration`, one workspace re-render and one right-panel
recompute per tool call, and one pane-header refresh per spinner frame while an agent runs.

## Not covered

- At the line cap, `truncate_rows_front` still drops one row per line printed, and an active filter
  still reruns once per wakeup in which rows were dropped.
- `CSI 3J` (clear scrollback), which Claude Code's classic renderer sends on every full redraw,
  clears history but leaves secret, filter and find state computed against the old rows. Fixing it
  needs the secret ranges rebased, which wants its own test.
- The rest of what makes Claude Code slow in a long session is Claude Code's own renderer;
  `CLAUDE_CODE_NO_FLICKER=1` switches it to the fullscreen renderer, which redraws only what is
  visible.

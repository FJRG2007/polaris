# BUG-0136: Polar Code session titles were the prompt's first line, tables included

- Area: Polar
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: the sidebar shows "┌─────────────┬────..." as a session's name; Chat names its conversations, Code does not)

## Seen

A Code session started from a prompt that opened with a pasted table was
listed in the sidebar as a row of box-drawing characters, and kept that name.
Chat threads get a short model-written title after the first answer; Code
sessions never did.

## Cause

- The browser named a new session with the prompt's first line as it stood
  (`titleFromPrompt` in `polar-code.tsx`), whatever that line was.
- Nothing named a Code session afterwards: Polar's model titles
  (`lib/polar/titles.ts`) were only wired to chat threads.

## Changed

- `dashboard/apps/web/src/lib/agents/session-title-text.ts`: `promptTitle`,
  the first line that reads as words - table borders and rows, code fences,
  Markdown marks and links skipped or taken out - used by the browser when
  the session starts.
- `dashboard/apps/web/src/lib/agents/session-title.ts`: after a turn ends,
  a session still carrying its prompt's title (the old first-line one or the
  new one) is named by the owner's helper model from the first prompt and
  answer, with the same prompt and cleaning as chat threads (`askTitle`). The
  write lands only over the title it read, so a rename always wins. When no
  model can answer, the cleaned prompt title replaces a junk one and the
  model is asked again next turn. Sessions started before this are renamed
  after their next turn.
- `dashboard/apps/web/src/lib/agents/session-service.ts`: a recorded
  `turn.end`, from hooks, Chat or Codex, starts the naming in the background.

This is how the tools Code follows do it: Claude Code asks Haiku for a 3 to 7
word sentence-case title of the session, and OpenCode runs a hidden `title`
agent on its `small_model` after the first message.

## Verified

- `test/agents/session-title.test.ts`: the owner's table prompt is titled by
  its words; Markdown is cleaned; the model's title replaces the placeholder,
  once; a chosen title is never replaced; a failed model call falls back to
  the cleaned title and is asked again next turn.
- `test/agents/agent-attention.test.ts` ("the session title"): naming is
  asked when a turn ends and not before (fails on origin/main).
- `test/polar/code-switch.test.tsx` (`titleFromPrompt`): a prompt opening with
  a table is named by its words (fails on origin/main).
- Not exercised: a real model call and a live session (no database or
  container on the development machine).

## If it happens again

The session's id, its stored first message, and the dashboard log lines
starting `[agent-session] <id>: could not name the session`.

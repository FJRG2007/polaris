# BUG-0343: A closing code fence stayed inside the code block as code

- Area: Chat
- Status: Fixed
- Reported: 2026-12-08, by the owner
- Where: `dashboard/apps/web/src/components/rich-text/code-fence.ts`, `dashboard/apps/web/src/components/rich-text/editor-code-block.tsx`, `dashboard/apps/web/src/components/rich-text/composed-shortcuts.ts`

## What happened

In the composer that Chat and Tasks share, typing ```` ```powershell ````, Enter,
the code, Enter and ```` ``` ```` left the three closing backticks in the block as
code. ```` ```powershell``` ```` on one line stayed a line of backticks, and a
fenced snippet pasted into an open block kept its fences.

## Cause

Opening a block was handled; closing one was not. Inside a code block the
composer's Enter handler (`rich-text-editor.tsx`, `handleKeyDown`, the
`codeBlock` early return) inserts a newline, and nothing else in the editor ever
looked at a fence typed after the code, so the backticks were ordinary text.
StarterKit's input rule also opened a block on ```` ```word ```` before the
closing fence of a one-line block could arrive.

## What was changed

- `code-fence.ts`: a plugin that reads the typed text from the document, the
  same way the inline shortcuts do, so a backtick from a dead key counts too.
  - A fence typed at the end of a block, on its own line or straight after the
    code, is removed and the caret moves to a line after the block.
  - A line that is a whole fenced block becomes that block: an empty block in
    the language when the content is only a language, otherwise a block holding
    the code.
  - A single fenced snippet pasted into an open block keeps only its code and
    gives the block its language if it had none.
- `editor-code-block.tsx`: the input rule opens a block on a bare fence and a
  space, or on a fence with a language and Enter, not on a fence followed by a
  word.

## Verified

- `test/rich-text/code-fence-typing.test.tsx` (12 tests) drives the real editor:
  closing on its own line and at the end of a line, the third backtick only,
  a fence in the middle of the code, both one-line forms, composed (dead key)
  backticks, both paste cases and the Markdown round trip.
- `test/rich-text`, the context-menu paste, unpainted code and task panel suites
  pass (35 files, 257 tests).

## Not verified

- Not exercised in a real browser or on a phone keyboard; the dead-key path is
  covered by a simulated composition in jsdom.

## If it happens again

Type the fence in the composer and read `editor.getJSON()`: backticks in a
`codeBlock`'s text mean `codeFencePlugin` did not see the typed range end at the
caret.

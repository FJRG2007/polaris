# BUG-0223: Typing right after choosing Edit on a message lost all but the first letters

- Area: Chat; menus everywhere
- Status: Fixed, watching
- Reported: 2026-12-01 (the two-browser E2EE test, then confirmed as a user-facing bug)

## Seen

Choosing Edit from a message's "More for this message" menu puts the message's
words in the composer with the caret at the end. Typing a correction straight
away, only one or two letters reached the box; the rest went nowhere. The
two-browser test (`sealed-chat.e2e.ts`, "edit: the other side sees the new
words only") failed the same way: the box held `t7` of a longer word, or the
focus was on `<body>` ten seconds after the menu had gone. The test had been
changed to wait for the menu to disappear before typing (3f144ef64f,
bd0305a097), which hid the bug without fixing it.

## Cause

A Radix menu stays on the screen for its exit animation after it closes, and
its options still answer the pointer while it fades
(`@radix-ui/react-menu` 2.1.4, `MenuItemImpl`): a pointer moving over an option
focuses that option, and a pointer leaving an option focuses the menu itself
(`onItemLeave` -> `contentRef.current.focus()`). After a click on Edit the
pointer rests on that option, and the option shrinks out from under it as the
menu zooms out, which the browser reports as the pointer leaving it. So the
menu took the focus back from the composer a moment after Edit had put it
there; the letters typed next went to the menu's type-ahead, and once the menu
unmounted the focus was on the page itself. The composer's retries
(`rich-text-editor.tsx`, up to 400 ms) could win the caret back only if the menu
had not taken it after the last one.

`keepFocusOnClose` already stopped the menu handing focus back to its trigger;
this was the other way a closing menu takes it.

## Changed

- `packages/ui/src/lib/menu-focus.ts`: `ignorePointerWhileClosing` - an
  option's pointer move or leave in a menu whose surface says
  `data-state="closed"` is prevented, which Radix reads as "do not move the
  focus".
- `packages/ui/src/components/dropdown-menu.tsx`,
  `packages/ui/src/components/context-menu.tsx`: every menu surface runs it on
  pointer moves (capture), and every option and submenu trigger on pointer
  leave. Every dropdown and right-click menu in the dashboard gets it, not
  only the chat's.
- `apps/web/test/e2e/chat-e2ee/sealed-chat.e2e.ts`: the wait for the menu to
  disappear before typing is gone; the edit is typed straight away, as a person
  does.

## Verified

- `packages/ui/test/menu-closing-keeps-focus.test.tsx`: Edit from a dropdown
  menu and from a right-click menu, with the exit animation reported the way a
  browser reports it so the menu stays on screen closed; a pointer leaving
  Edit and a pointer moving over Delete leave the caret in the box. All four
  fail without the change and pass with it.
- The rest of `packages/ui`'s menu tests pass unchanged.

## Not verified

The two-browser workflow is the check in a real browser; this file is updated
with its result on the pull request.

## If it comes back

`document.activeElement` a few hundred milliseconds after choosing the option,
and whether the menu's surface (`[data-radix-menu-content]`) was still in the
page with `data-state="closed"` at the time.

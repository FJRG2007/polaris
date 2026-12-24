# BUG-0297: notices and list rows squeezed their text into a narrow column on a phone

- **Area:** UI
- **Status:** Fixed, watching
- **Reported:** 2026-12-04, seen on the chat safety-number banner (fixed there in #1345) and found in the same shape across the dashboard
- **Fixed in:** this change

## What happened

On a phone, a notice with buttons beside its text - a chat safety-number
banner, a hospitality setup step, a webhook row, a finance balance line - kept
the buttons on the same line and squeezed the text into a column two or three
words wide. At 360px the chat banner's text was 147px wide beside its two
buttons, five lines tall, with half the row empty.

## Why

The rows are `flex flex-wrap` with the text as `flex-1`. A flex line breaks on
each item's flex basis, and `flex-1` sets the basis to zero, so the text always
"fits" on the line and the buttons never move to a line of their own. The text
shrinks instead.

## Fix

The text of every such row takes a real basis, `flex-[1_1_16rem]`, so when the
row is narrower than the text plus the buttons, the buttons wrap below it; the
buttons take `ms-auto` so they sit at the end of the line they land on. Wide
screens are unchanged. Rendered headless with the real class strings:

| Row (360px wide) | Text width before | Text width after |
| --- | --- | --- |
| Chat safety-number banner | 147px | 300px |
| Hospitality setup step | 191px | 334px |
| Webhook row | 156px | 336px |

At 1024px all three are identical before and after.

`test/design/layout-guards.test.ts` now walks every `.tsx` under `apps/*/src`
and `packages/ui/src` and fails on a `flex flex-wrap` row whose zero-basis text
item sits beside a button or link, unless the text has a basis or a minimum
width of its own. A self-closing spacer and a field beside its button are not
flagged.

## Still open

Nothing, once the screens are seen on a phone.

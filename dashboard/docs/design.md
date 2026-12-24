# The design system

Polaris is looked at for hours at a time by somebody who is trying to find out
whether something is broken. Everything below follows from that: the surfaces are
quiet, the density is high, and color is spent only where it carries meaning.

Everything here is a token. If a screen needs a color, a radius, a shadow or a
duration that is not in this file, the answer is almost always one of the ones
that is.

## The four scales

### Depth

`background` -> `surface` -> `card` -> `elevated`. Four steps, each lighter than
the last in the dark theme, each separated by a hairline `border` rather than by
a shadow.

| Token        | What sits on it                                           |
| ------------ | --------------------------------------------------------- |
| `background` | The page itself.                                          |
| `surface`    | The chrome: the top bar and the navigation rail.          |
| `card`       | Panels, cards, table containers.                          |
| `elevated`   | Menus, selects, dialogs - anything that genuinely floats. |

`elevated` exists because a popover opened over a card has to sit above it, and
a popover painted in `card` over a card is a rectangle with a border in the
middle of the screen. It is the only tier that carries a shadow
(`shadow-popover`, or `shadow-modal` for a dialog), which is what makes a shadow
mean something when one appears.

A page somebody writes on is not one of the four. A document is a sheet of a
fixed width, and drawn in `card` on `background` its edge disappears in the
light theme, where both are white or nearly. It sits on `canvas`, a desk a step
below the ground in every theme, and is drawn in `paper` with a `paper-edge`
hairline, so where the page ends is never a question. Use the three together
and only for that.

### Text

Three steps, and they are not interchangeable:

| Token                    | For                                                 |
| ------------------------ | --------------------------------------------------- |
| `text-foreground`        | The value. What the reader came for.                |
| `text-muted-foreground`  | The label beside it, and body copy.                 |
| `text-foreground-subtle` | The hint under it, a group heading, a resting icon. |

Two steps is what makes a dense screen unreadable: a table row has a value, a
label and a timestamp, and painting the last two the same gray means the eye has
to read all three to find one.

### Radius

4px (`rounded`/`rounded-sm`), 6px (`rounded-md`), 8px (`rounded-lg`), 12px
(`rounded-xl`). The whole scale moves together from `--radius`. Menu items and
small controls take the bottom of the scale, cards the middle, dialogs the top.
Nothing is a capsule except an avatar, a switch, and a scrollbar thumb.

### Motion

One easing curve (`--ease`) and two durations: `duration-fast` (120ms) for a
hover or a color change, `duration` (180ms) for something that moves or
appears. Nothing has a duration of its own, nothing bounces, and nothing scales
under the cursor. `prefers-reduced-motion` switches all of it off in one rule in
`tokens.css`.

## Color

The neutrals carry a faint cool cast and almost no saturation. A hue washed
across every surface is the difference between an interface that looks designed
and one that looks themed.

Violet (`primary`) is the accent, and it is spent in four places and no others:

- the active row in the navigation rail,
- the primary action in a form or a dialog,
- the focus ring,
- a selected item's check.

`success`, `warning` and `danger` mean state, never emphasis. A badge is
`warning` because something needs attention, not because it should stand out.

## Type

**IBM Plex Sans** for the interface, **IBM Plex Mono** for code, terminals,
hashes and identifiers. Self-hosted (`apps/web/src/fonts`, see the NOTICE there)
so a build needs no network and no visitor is announced to a font service.

The interface sets at 13px, not 16px. A control plane is a dense instrument and
16px body text turns a table of eight columns into a table of four:

| Size | Used for                                             |
| ---- | ---------------------------------------------------- |
| 17px | The page title. One per screen, and one size for it. |
| 15px | A dialog title.                                      |
| 14px | A section heading inside a page (`h2`).              |
| 13px | Everything: rows, fields, buttons, menus, body copy. |
| 11px | Group headings and badges, uppercase with tracking.  |

A page title is `text-[17px] font-semibold tracking-tight`, whether it comes
from `PageHeader` or from a screen that writes its own `h1`. It was `text-lg` on
fifty screens, `text-xl` on seventeen and `text-2xl` on thirteen, which is three
answers to one question and the fastest way to make a product look assembled
rather than designed. The public marketing and legal pages are not bound by this

- they are a different kind of page and set their titles large on purpose.

Numbers that are compared down a column - sizes, durations, counts, chart axes -
render with `font-variant-numeric: tabular-nums`, which `table` and the
`.tabular` class turn on.

A column heading is a label rather than a row of data, and `thead th` says so
once for every table: 11px, uppercase, tracked, subtle. It is a rule rather than
a class because the tables that most needed it were the ones whose `<thead>`
carried no class to add to, and its specificity is low enough that any utility
on the cell still wins - a right-aligned heading keeps its alignment.

A list table has one column that gives - the name, carrying `w-full max-w-0` -
and from `lg` up that column has a 12rem floor, set once in `tokens.css` for
every heading with those two classes. Without it the other columns took their
full width first and the name column was left a few pixels wide, its badges cut
to "Tem..." and stacked one per line. With it a table that genuinely does not
fit scrolls, which is the rule for wide tables anyway. Columns arrive at the
widths where they fit beside that floor (`lg`, `xl`, `2xl`), and what is not
drawn yet is folded under the name. A row that spans columns (a group heading)
never uses a `colSpan` counted for the widest layout: below it, the extra span
adds an empty column of its own that the table hands width to. Give it one cell
per column instead, hidden at the same widths. A status cell is two lines at
most, neither of which wraps: the badge and why, then when.

## Controls

Heights come from one scale: 24px (`xs`), 28px (`sm`), 32px (`md`, the default),
36px (`lg`). A field is 32px and reads as a recess: `bg-field`, darker than the
card it sits on in both themes, with a hairline edge that firms up on hover. It
is its own token rather than an alpha of the page background, which is a recess
on the dark theme and invisible on the light one - there the page is 97% and the
card over it is white. A filled button carries a hairline top edge, which is
what stops a solid fill from reading as a rectangle pasted onto the page.

A page's Save, Discard or Create bar is `FloatingSaveBar` from `@polaris/ui`: a
floating card clear of the window's edges, never a full-width strip glued to
the bottom. It is sticky, so scrolled to the end it sits under the last field
rather than over it. `apps/web/test/design/floating-save-bar.test.tsx` refuses a
hand-written one.

A row of buttons wraps rather than spills. The share dialog's footer ran its
Cancel/Share pair and its Copy link/History group on one line each
(`flex justify-end gap-2`, `flex min-w-0 items-center gap-2`); at a narrow
width, a larger text size, zoom or a longer translation the buttons ran past
the dialog's edge and under Done - `min-w-0` let the group shrink below its
own buttons' width on top of it. The write-up is
`docs/bugs/dashboard/BUG-0380-dialog-footer-buttons-spill.md`.

- An end-aligned row of buttons (`justify-end`) or a spread footer ruled off
  with `border-t` that opens with a button, a button group or a labeled
  switch carries `flex-wrap`. `DialogFooter` already does.
- A group of buttons inside such a row does not also carry `min-w-0` - that
  lets it shrink under its own content instead of letting the row wrap.
- The exception is a table row's own actions (a switch, edit, a menu) inside
  a `<td>`: the column is as wide as they are, so wrapping stacked them one on
  top of the other and made every row three times taller
  (`docs/bugs/dashboard/BUG-0385-table-row-actions-stacked.md`). Those rows carry
  `flex-nowrap` instead.

`apps/web/test/design/action-rows-wrap.test.ts` scans every app and package
for a row or footer matching that shape without `flex-wrap`, and the share
dialog's footer group for `min-w-0` or a missing `flex-wrap`. It also refuses
a wrapping end-aligned row found inside a table cell.

## Tab strips

A row of tabs or segments is read on a phone too, and at 360px eight labels do
not fit side by side. The UPS screen in Places showed what happens when a strip
shares the width out anyway: every option was `min-w-0 flex-1 truncate`, so each
got an eighth of the row and came out as "O...", "E...", "P..." - a row nobody
could read. Underline strips drawn as a plain `flex` row failed the other way:
the last tabs ran off the side of the screen, or a two-word label broke onto
two lines. The write-up is
`docs/bugs/tab-strips-crushed-their-labels-on-a-phone.md`.

- **A set of options is `SegmentedControl`** from `@polaris/ui`. It is a
  `ScrollRow`: on a wide screen its options share the width (`flex-1
basis-auto`) as before; when they do not fit, the track scrolls sideways
  (wheel, faded ends) and keeps the chosen option in view.
- **An underline strip or any other hand-drawn tab row is a `ScrollRow`** - or
  at least `overflow-x-auto`, or a row that wraps - and every tab in it is
  `shrink-0 whitespace-nowrap`. A tab is never narrower than its label.
- `ScrollRow` brings the chosen child into view by itself: whichever child
  carries `aria-current`, `aria-selected="true"` or `aria-checked="true"`. Mark
  the open tab with one of those and nothing else is needed.
- A label is never cut to make a strip fit. Truncating is for a name in a list
  row, not for one of a handful of choices that all have to be readable.
- A strip does not need its own `overflow-x-auto` wrapper around a
  `SegmentedControl`; the control already scrolls.

`apps/web/test/design/tab-strips.test.tsx` renders `SegmentedControl` and fails
if it loses the scroll or lets an option shrink, and scans every app for a
`tablist`, a `role="tab"`, an underline tab or a hand-drawn option that is
`flex-1 truncate` in a row that neither scrolls nor wraps.

## Empty states

`EmptyState` from `@polaris/ui`: an optional icon, a short statement of what is
not there, a sentence about it, and - whenever one exists - the control that
fixes it. A screen that says "no servers yet" and offers no way to add one has
told somebody they are stuck.

`bare` drops the dashed frame, for an empty state inside a panel that already
draws its own edge.

A dashed border does not always mean empty: it also means "drop a file here".
Those stay as they are.

## The focus ring

There is one, it is defined once in `tokens.css`, and it applies to every
focusable element through a zero-specificity `:where()` rule. A component must
not restate it, and must not disable it. It is keyboard-only
(`:focus-visible`): a mouse press already told the user what it hit.

A text field is the exception: browsers treat a click into an `input`,
`select` or `textarea` as `:focus-visible` too, since typing is about to
follow. A second, more specific rule after the general one draws that ring on
the field's own edge (`outline-offset: -1px`) instead of outside it, so it
never reads as a second box around the field and a toolbar or card that clips
its overflow cannot cut it in half. Checkboxes, radios and the other
non-typing input types keep the outside ring.

### Radio choices

A choice among a few options that is not about what is on screen right now is `RadioGroup` from
`@polaris/ui`: `plain` (a dot and its label), `card` (a bordered box per option, with an optional
description) or `row` (a divided list). It is `role="radiogroup"` with one tab stop and arrow keys
that move and choose. A row that builds its own markup uses `RadioMark` for the dot. A native
`<input type="radio">` is refused by `apps/web/test/design/no-native-radio.test.ts`.

## Where it lives

```
packages/ui/src/styles/tokens.css   every token, and the rules that apply to everything
packages/ui/src/tailwind-preset.ts  the tokens as Tailwind scales
packages/ui/src/components/         the primitives built on them
packages/ui/src/shell/              the application chrome
packages/ui/src/automation/         the automation editor every app shares: the WHEN / IF /
                                     THEN form, the diagram, the graph model under both, and
                                     the rule list / run log pieces (`rules.tsx`) a screen
                                     draws its rules and their run history with (Places'
                                     automations, Mail's filters, CRM's workflows)
apps/web/src/app/globals.css        the webfonts, the Overview grid, syntax highlighting,
                                     React Flow's base styles for apps that draw diagrams
apps/web/src/fonts/                 the typeface, and its licence
```

## Adding to it

Reuse before adding. A new token is justified when a value is needed in more
than one place and means the same thing in both; a value used once belongs in
the component that uses it. A new color is almost never justified - if a screen
wants a fifth status color, the question is usually whether it has five states.

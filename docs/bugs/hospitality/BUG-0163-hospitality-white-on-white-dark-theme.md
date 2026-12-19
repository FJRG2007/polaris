# BUG-0163: Hospitality's menu was white with white text on the dark theme

- Area: Hospitality, design system
- Status: Fixed, watching
- Reported: 2026-11-30 (owner, Menu tab on the dark theme)

## Seen

On the dark theme the Menu tab's product tiles were near-white with white text,
unreadable. The same happened to the kitchen's message bar and the waiter's
list of guest requests. Separately, the standard view was larger than every
other Polaris app: every button, tab and field had a 44 px floor even at a desk
with a mouse.

## Cause

The Tailwind preset uses `darkMode: ["class"]`, so a `dark:` class waits for a
`.dark` class on `<html>`. No theme sets one: the dark theme is the default and
puts no class at all (`themeClass("dark") === ""`), `midnight` and `graphite`
put their own names. Every `dark:` class in the dashboard was dead, so a tile
drawn as `bg-sky-50 dark:bg-sky-500/10` kept its daylight fill under the dark
theme's white foreground.

The density came from `TOUCH` and `TOUCH_PAGE` (`screens/touch.ts`), which floored
every target at 44 px with any pointer (BUG-0114), and from hard-coded `h-11`
tabs, chips, selects and the search field.

## Changed

- `dashboard/apps/web/tailwind.config.ts`: `dark:` applies unless the root is
  `.light` or `.system`, and under `.system` when the machine prefers dark.
  The preset itself is unchanged, so the site and the browser extension, which
  build from it, are untouched.
- `screens/touch.ts`: no floor in the standard view; touch mode (automatic on
  any screen with touch points) floors at 44 px, the basic view at 56 px.
  Tabs, the category chips, selects and the search field start at the design
  system's sizes.
- The pickup status page's ready card is `green-700` with full white text
  (2.95:1 before).

## Verified

- `test/design/dark-variant.test.ts` compiles a class with the dashboard's config
  and checks which theme roots it reaches.
- `test/hospitality/screens/menu-tiles.test.tsx` renders the Menu tab and checks
  each tile's fill pairs with a dark tint, and the two views' densities.
- Every hospitality screen test's rendered DOM (100 renders) was loaded in
  headless Chrome with the compiled stylesheet on the dark, light, midnight and
  graphite themes: 0 text elements under 3:1 after, 22 to 25 per dark theme
  before (ratios down to 1.03:1 on the menu tiles).

Not verified: the deployed dashboard in a browser, and a real touch terminal.

## If it happens again

Note the theme (Settings, Appearance), the screen and the element; check whether
its classes use `dark:` and whether the root's class is one of the dark themes.

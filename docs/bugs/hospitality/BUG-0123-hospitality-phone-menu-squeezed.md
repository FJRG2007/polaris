# BUG-0123: On a phone the menu was a 144 px strip and jumped when an item was added

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29 (owner: scroll problems on the handheld)

## Seen

With a table open on a 360x740 phone the product grid was 144 px tall, about
one and a half rows, under the header, the check lines and the buttons. After
scrolling the menu and tapping a product, the menu moved 57 px under the
finger, so the next tap could land on the wrong product.

## Cause

- The check lines took up to 30% of the height under the menu, and the menu
  only had what was left (`min-h-36`).
- "Fire next course" hid while there were new items, so the footer lost a row
  on the first tap; the menu grew and its scroll position was clamped.
- The check lines' `max-h-[30%]` grew with each line, shrinking the menu.

## Changed

`screens/service-screen.tsx`:
- Below 640 px the menu and the check take turns at full height, as on Square
  and Toast Go handhelds: an "Order (n)" / "Menu" button beside the total
  switches them; the count and the total change on every tap as feedback.
- From 640 px the check lines have a fixed share of the height, so a line added
  never resizes the menu.
- "Fire next course" and takeaway "Send and pay" stay on screen (disabled when
  they cannot run) so the footer height never changes with the check.

## Verified

Headless harness, shell and device frames at 360x740, 1280x800, 1366x768 and
1920x1080: menu scrolled, product tapped by coordinates, scroll position the
same after the tap on all 8 runs (was 240 -> 183/205). Grid height at 360x740
252 px with the check hidden. `order-layout.test.ts` pins the classes. Not
verified on a real phone.

# BUG-0122: Pay sat disabled next to Send with no reason given

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29 (owner: "not even I know how it is used")

## Seen

With new items on a check, Pay was greyed out next to Send and tapping it did
nothing, so a waiter could not tell why the check would not charge. With
nothing new, Send stayed on screen disabled beside Pay. On a 360 px phone the
two shared a row and "Marchar" was cut to "Marc...".

## Cause

Both buttons were always rendered; only their enabled state followed the check.

## Changed

`screens/service-screen.tsx`: one filled action at a time. Send shows while
there is something new to send; Pay shows once there is nothing left to send
(both only while a held course can still be fired). New items are always sent
before the check is paid, which is the order a bar works in.

## Verified

`test/hospitality/screens/order-layout.test.ts`; headless renders at 360x740
and 1280x800 before and after adding an item. Not verified on a real handheld.

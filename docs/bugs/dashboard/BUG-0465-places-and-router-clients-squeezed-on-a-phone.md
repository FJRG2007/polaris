# BUG-0465: Places screens and Router clients are squeezed on a phone

- Area: Places, Router
- Status: Fixed, watching
- Reported: 2026-12-25
- Where: dashboard/apps/places/src/screens, dashboard/apps/web/src/app/(app)/router/clients/clients-view.tsx

## What was seen

Reported as "Overview is not adapted to mobile, and others too, like Devices".
Router > Clients scrolled a box inside a scrolling page.

## Confirmed cause

Rows and toolbars laid out for a wide screen: the camera list's name column
collapsed to nothing, the device search shrank to its icon, the room strip was
cut by a second picker, filters took the first screenful of Events, the timeline
labels took over a third of the tracks, and an automation's name was crushed by
its outcome. The clients list capped its own height and scrolled inside the page.

## What changed

Phone layouts for those, below `sm` (the camera list's columns below `md`).
Router clients keeps its filters in a sheet, draws compact rows and is scrolled
by the page. Desktop layouts are as before.

## Verified and not

Rendered in headless Chrome at 360 and 414 px from the real components with
made-up data: Overview, Devices, Accounts, Cameras, Events, Timeline, Clips,
People, Alerts, Automations, Wall panels, Settings and Router clients, with no
horizontal page scroll; clients also at 1280 px. Not rendered: UPS, NAS,
Machines and Home network screens, dialogs, the app shell, and a real phone.

Overview showed no overflow with that data; only the odd last summary tile was
widened. If it still looks wrong, collect a screenshot and the phone's width.

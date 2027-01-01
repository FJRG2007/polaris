# BUG-0514: Matter devices and buttons are only polled

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-30 (audit after BUG-0511)
- Where: `dashboard/apps/places/src/lib/drivers/matter.ts`

## Seen

Read from the code, not reported from a device: Matter has no `listen`, so a
change nobody asked for waits for the next poll (about 30 s, twice that with
no screen open), and one undone before then is never seen.

## Cause

The driver only reads. The vendor side offers: Attribute and event subscriptions. Source: https://github.com/project-chip/matter.js.

## Fix

The Matter bridge serves a node's changes over one held request (`/nodes/<node>/changes`), fed by the Matter server's events after `start_listening` (`attribute_updated`, `node_event`, `node_updated`, `node_removed`), which Home Assistant's Matter integration subscribes to the same way (home-assistant/core, `homeassistant/components/matter/adapter.py`; event shapes in matter-js/matterjs-server, `packages/ws-controller/src/server/WebSocketControllerHandler.ts`). The account is then only reconciled every 5 minutes. A bridge still on an older image answers 404 and its devices are polled, until the update redeploys it (`side-upgrade.ts`).

## Guard

`test/home/matter-push.test.ts`: the server's events through a fake bridge stream start a trigger, with no timed read.

## Lesson

A service of our own that already holds the vendor's subscription has to pass it on, not only answer reads.

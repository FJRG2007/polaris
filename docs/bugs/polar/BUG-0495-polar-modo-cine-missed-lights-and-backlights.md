# BUG-0495: Polar's "Modo cine" draft missed lights and every backlight, and chained the steps

- Area: Polar, Automations
- Status: Fixed, not yet in a release
- Reported: 2026-12-27, by the owner: "when I asked Polar to make it, it made it wrong too"
- Where: `dashboard/apps/places/src/lib/mcp-tools.ts` (`places_devices`), `dashboard/apps/web/src/lib/polar/prompt.ts`

## What happened

Asked for a cinema mode that turns off every light except the bathroom, turns
off the switches' backlights, and on deactivation turns the living room and
kitchen lights and backlights back on, Polar saved a draft that:

- turned off only three named lights (living room, kitchen, dressing room), not
  every light but the bathroom;
- had no backlight step at all;
- chained the steps (trigger -> living room -> kitchen -> dressing room), so they
  ran one after another (see BUG-0494 for the engine side).

Seen in the prod draft's edges: `activar -> apagar_salon -> apagar_cocina ->
apagar_vestidor`, `desactivar -> encender_salon -> encender_cocina`.

## Cause (confirmed in code)

- `places_devices`, the tool Polar reads devices with, never said that a switch
  has a backlight, so Polar could not know the action existed. Automation steps
  do accept `backlight-on` and `backlight-off` (`automation-kinds.ts`).
- The prompt said nothing about "all lights except X" meaning every light in the
  device list, about putting devices with the same action in one step, or about
  covering every part of the request. Until #1948 it also said nothing about
  steps side by side.

## Fix

The device line now says "has a backlight (automation steps: backlight-on,
backlight-off)" for every device that reports one, and the structured row carries
`backlight`. The prompt asks for devices with the same action in one step, every
light minus the exclusions for "all lights except X", backlight steps on the
devices that have one in the rooms asked for, and a plain note on any part the
steps could not do.

## Tests

`test/mcp/app-tools-places-freshness.test.ts`: a switch with a backlight is said
to have one, a light without one is not.

## Not verified

Polar has not built the draft again with the new prompt. Model output can still
vary.

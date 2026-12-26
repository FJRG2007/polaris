# BUG-0478: LG speakers were not offered with the LG ThinQ account

- Area: Places device connections (`lg-thinq`, `lg-speaker`)
- Status: Fixed, watching
- Reported: 2026-12-25 (owner)
- Where: `dashboard/apps/places/src/screens/devices/lg-speakers.tsx`, `lib/drivers/lg-thinq.ts`, `lib/device-accounts.ts`

## Seen

One house held two LG ThinQ connections for the same LG account: an old one
refused for a missing token permission and a newer one working. Neither listed
a device, because the house has only LG speakers and a soundbar, which LG's
ThinQ Connect API never lists. The dialog and the empty account only said to add
them as an LG speaker somewhere else.

## Why

- The ThinQ driver declared no `identity`, so the same token made a new row
  every time instead of joining the one already there.
- The speakers Polaris finds on the network were only shown inside the separate
  LG speaker connection.

## Not established

Why the older row stayed refused while the newer one worked. A reconnect and a
new connection send LG the same requests, so the older row most likely still
holds another token; `places.deviceAccount.reconnect` in the audit log says
whether a reconnect ever succeeded.

## Fix

- The token (hashed, with the country) is the ThinQ identity. Connecting it
  again joins the existing row, and reconnecting an empty refused row with a
  token another row holds folds it into that one.
- A refused connection that holds nothing beside a working one offers to be
  deleted.
- The LG ThinQ dialog, and an LG ThinQ account with no appliances, list the LG
  speakers found on the network with one press to add each.
- An LG Cast receiver that names its maker only in its own name is found too.

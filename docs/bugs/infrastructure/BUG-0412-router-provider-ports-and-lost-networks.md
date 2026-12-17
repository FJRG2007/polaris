# BUG-0412: Provider ports not recognized, and networks lost before they were applied

- Area: Router
- Status: Fixed, unverified on the reporter's router
- Reported: 2026-12-17 (owner)
- Where: `dashboard/apps/web/src/lib/router/equipment/routeros.ts`, `wan.ts`, `dashboard/apps/web/src/app/(app)/router/equipment/plan-draft.ts`

## Seen

1. The MikroTik keeps its first eight ports for internet providers. Polaris
   marked only the first two as internet and offered the rest as free.
2. The owner added the same Wi-Fi network twice on one day and neither was there
   the next.

## Cause

1. A port counted as internet only when it had a DHCP client or a static default
   route named it. The router's `WAN` interface list, where an operator says
   which ports are for providers, was never read, so a port still waiting for its
   line looked free. Separately, Polaris took at most four lines.
2. Networks are a draft until Apply, and the draft lived only in the page. On the
   owner's instance nothing was ever applied: no plan is stored and the audit log
   holds no network change. Apply is off until the port to the access point is
   checked, the list showed the draft like any other network, and leaving the
   screen or reloading dropped it. BUG-0409 says the network had been applied;
   the instance's own records say it had not.

## Fix

- The status read asks for `/interface/list/member` and marks every enabled member
  of the `WAN` list as internet. A router that refuses that read still has a status.
- Up to eight lines, with a probe address each.
- Networks and internet lines not applied yet are kept in the browser and offered
  back, only over the plan they were made from, to the same account, for 30 days
  or until the router is removed. Each network and line not on the router is
  marked "Not applied yet". Wi-Fi passwords are not kept: the screen names the
  network whose password has to be typed again, a changed one included.
- Places > Home network keeps a draft of its own, so it never applies what was
  left unapplied on Router.
- A new line starts on a port the router keeps for providers when one is left.

## Not verified

The owner's router was not read: that its ports are in a list named `WAN` is the
usual setup, not something seen there.

## If it happens again

Ask which interface list the ports are in (`/interface/list/member`), and look
for `router.equipment.networks` in the audit log. A missing row only suggests that
a network was never applied, since a failed audit write is ignored: check the saved
plan and the router's own records too.

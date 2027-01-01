---
id: BUG-0564
title: A Polaris runner shows as offline, or takes a job that never starts
status: fixed-watching
area: runners
location: crates/polaris-hostd/src/deploy.rs
related:
  - dashboard/apps/web/src/lib/runners/runner-host.ts
  - dashboard/packages/core/src/runner-fence.ts
  - docs/bugs/ci-and-releases/BUG-0563-runner-refuses-pull-requests-from-own-branches.md
reported: 2027-01-01
fixed: 2027-01-01
fix_commit: "fix(runners): a fenced runner keeps its connection to GitHub"
---

## What was seen

A runner went offline minutes after it started, and another was given a job that
GitHub kept showing as queued. The runner's log: "The HTTP request timed out
after 00:01:40", again and again. The machine itself reached GitHub normally.

## Cause

The fence removes the runner's route to its own network and black-holes every
private range, the gateway's address included. With source checks on
(`rp_filter`, 2 on Ubuntu) the kernel then drops the ARP requests the gateway
sends to find the runner. The machine forgets where the runner is a few seconds
after the last packet, and every answer is lost until the runner happens to ask
first. GitHub hands out jobs over a request that stays quiet for up to 50
seconds, which is exactly the connection that died.

Measured inside the runner, connections quiet for 12 to 16 seconds: 6 of 6 timed
out, and the machine's neighbor entry for it was `FAILED`. With `rp_filter` at 0,
6 of 6 answered.

## Fix

- A fenced runner starts with `rp_filter` at 0. It has one interface, so the
  check protected nothing, and the routes are still gone.
- On the machine Polaris runs on, the runner uses the engine's own bridge, as it
  already did on other servers. A network per runner took one of the engine's
  few default ranges, and this server had run out of them.

Tried on a server in its final form: connections quiet for 10 to 40 seconds
answered, and the LAN, the machine and the bridge's gateway stayed unreachable.

## If it happens again

`ip neigh` on the machine for the runner's address, and the three
`/proc/sys/net/ipv4/conf/{all,default,eth0}/rp_filter` inside the runner.

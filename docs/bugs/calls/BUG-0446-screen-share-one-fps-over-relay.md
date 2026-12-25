# BUG-0446: A screen shared through the relay arrives at about one frame a second

- Area: Calls
- Status: Open (cause not established; diagnostic added)
- Reported: 2026-12-24 (owner)
- Where: `dashboard/apps/web/src/app/(app)/chat/call-share-report.ts`

## Seen

A person sharing their screen from outside is seen at about one frame a second.
The same two people on the same networks see it smooth on Discord and Google Meet.

## Measured on the server (2026-12-24, about 00:55 UTC)

- Two participants. The viewer on the LAN (`192.168.10.x`), the sharer arriving
  through the relay's call link (`wg-nat-0000ca11ed00`, a `172.x` address).
- 40 minutes of LiveKit log: 166 "ice reconnected or switched pair", 83
  "following nomination away from idle selected pair", both participants,
  publisher transport. The selected pair flips between the two host candidates
  (the LAN address and the relay's) against the same remote address.
- About 2.9 Mbit/s each way through the call link's network namespace. Tunnel CPU
  3.6%, LiveKit 7.7%.

## The pair flapping: explained, and not the cause

Confirmed from source (LiveKit v1.14.0 and its pion/ice fork `v4.4.8-warp.5`):

- With `node_ip` or a STUN answer plus `advertise_internal_ip`, the address
  rewrite appends a second host candidate for the one listening socket
  ([gather.go `gatherCandidatesLocalUDPMux`](https://github.com/livekit/ice/blob/v4.4.8-warp.5/gather.go)).
- `UDPMuxDefault.GetConn` hands both candidates the same queue per ufrag, so two
  receive loops read it and each packet is credited to whichever wakes first.
- So one path looks like two pairs. When the selected one happens to get no STUN
  for 3 s, LiveKit's [nomination follower](https://github.com/livekit/livekit/blob/v1.14.0/pkg/rtc/nominationfollower.go)
  "switches". It also explains the LAN viewer flipping to the relay's candidate
  with an unchanged `192.168.x` source, which no real path could produce.
- A switch changes nothing on the wire: the same socket sends to the same remote
  address, and the browser's own pair does not move. It cannot reset the
  sender's bandwidth estimate, so it was not "fixed" by configuration. Removing
  either candidate would cut off LAN or relayed callers.

## Cause of the one frame a second

Suspected, not proven: the sharer's send estimate sits near the 2.9 Mbit/s seen
on the link. The 720p15 copy (up to 1.5 Mbit/s, kept enabled by dynacast while a
higher copy is watched) is allocated first, and the full-size copy the viewer
watches gets the remainder, too little for 1440p, so it drops frames
(BUG-0161, BUG-0264, BUG-0332, BUG-0406).

Unknown: why the estimate stays that low on a link measured at 9-13 Mbit/s over
TCP (`crates/polaris-tunnel/src/engine.rs`, `Limits::default`). Candidates: loss
or jitter between the relay server and the house, or in the nested userspace
tunnels (web link carrying the call link, default UDP socket buffers).

## Changed

No behavior change to the share. While a screen is shared, the sharer and each
viewer showing it report figures every 15 s, written to the web container's log.

## Verified

`call-share-report.test.ts`. Not exercised: a real call.

## If it happens again

Read the web container's lines `polaris: call share stats {...}` for the meeting.

| Field | Reading |
| --- | --- |
| sharer `capturedFps` | low: the capture, not the network |
| sharer `availableKbps` | the send estimate; compare with the layers' `kbps` |
| sharer `layers[].limitation` | `bandwidth` or `cpu` |
| sharer `layers[].fps`, `width`, `height`, `rid` | which copy is starved |
| sharer `layers[].lossPercent`, `rttMs` | loss or delay on the sharer's path to LiveKit |
| sharer `pairChanges` | the browser's own path moving (not the server's log lines) |
| viewer `layers[].fps`, `width`, `lost`, `freezes` | which copy arrives, and loss on the last hop |

Loss on the sharer side with a low estimate points at the relay path; read the
call link ends' drop counters (`/metrics` of the house end) next. A high
estimate with few frames points at the encoder.

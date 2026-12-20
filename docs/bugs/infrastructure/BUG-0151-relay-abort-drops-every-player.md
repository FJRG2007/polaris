# BUG-0151: The relay's tunnel crashed and dropped every player when one slow player was online

- Area: Backup access (relay tunnel daemon, `crates/polaris-tunnel`)
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: everybody on the Minecraft server kicked at once, only while one particular player was connected)

## Seen

On the relay host the tunnel container carrying the public game ports
restarted three times on 2026-11-30 (16:45:37, 16:47:15 and 18:38:01 UTC).
Each time it logged

```
panicked at vendor/smoltcp/src/wire/tcp.rs:81:13:
attempt to subtract sequence numbers with underflow
```

and at the same second the game server logged every player as timed out or
disconnected. It only happened while one player, on a slower home connection,
was online; the others alone never set it off.

## Cause

The daemon runs every relayed connection on one userspace TCP stack (smoltcp
0.12.0, vendored). Two upstream bugs, fixed after 0.12.0, let one connection's
receive bookkeeping run past the window it last advertised:

1. **Bytes past the advertised window were accepted.** The receive check
   (`process` in `vendor/smoltcp/src/socket/tcp.rs`) took anything the buffer
   had room for, not what the window it advertised allowed. With a 128 KiB
   buffer the window is advertised scaled by 4 and rounded down, so taking a
   byte while nothing is read moves the advertised edge back by up to 3
   bytes. A player who downloads more slowly than the server sends fills the
   relay's buffer; the home end keeps sending up to the edge it was first
   given, those last bytes were accepted, and the next poll computed
   `last_ack + last_win - next_ack` (`last_scaled_window`, called from
   `window_to_update` in `dispatch`) below zero. Upstream: f56ed8b, "tcp:
   Reject bytes outside the receive window" (smoltcp-rs/smoltcp#1079, fixing
   #1048 and #1051, the same panic).
2. **A FIN at a zero-window edge** makes the same subtraction underflow.
   Upstream: 336a1dd, "tcp: clamp scaled window at the advertised edge".

`SeqNumber - SeqNumber` panics on a negative result, and the daemon's release
build aborts on panic, so one connection's arithmetic ended the process and
every connection through it.

The relay was also still running tunnel 0.1.0: its containers are recreated
only when `RELAY_SPEC` changes, and the tunnel image had moved to 0.1.4
without it, so no tunnel fix since 0.1.0 had reached it.

## Fix

- Both upstream fixes applied to `vendor/smoltcp/src/socket/tcp.rs`, with
  their tests and a regression test for the scaled-window rounding case
  (`test_recv_past_a_scaled_window_that_rounded_back`); all three panic
  with this exact message before the fix.
- `SeqNumber - SeqNumber` (`vendor/smoltcp/src/wire/tcp.rs`) answers zero
  instead of panicking in a release build, with a `debug_assert` so the
  tests still stop on it. Zero is the conservative answer at every call
  site (nothing acknowledged, no window, nothing to send).
- The image sets `RUST_BACKTRACE=1` and keeps symbols, so a future panic
  names its callers.
- Tunnel 0.1.5, and `RELAY_SPEC` 8, so the Update button brings both relay
  ends up on it. That bring-up waits until nobody is in a call or a game.

## If it comes back

Every player on the relay drops at the same second, and the relay's tunnel
container (`wg-pub-*-wg` on the relay host) shows a restart at that time,
with `subtract sequence numbers` or any other `panicked at` line in its log.
The log now carries a backtrace naming the call site; a debug build of the
same segments would stop at the `debug_assert` in `wire/tcp.rs`.

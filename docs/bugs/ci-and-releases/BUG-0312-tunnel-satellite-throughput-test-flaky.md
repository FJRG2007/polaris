# BUG-0312: The tunnel's satellite throughput test fails at random on CI

- Area: CI
- Status: Watching
- Reported: 2026-12-05, found by the integrator watching CI
- Where: `crates/polaris-tunnel/tests/review.rs`, `throughput_at_satellite_round_trip`

## What happened

The `rust` job of #1370 (run 47524671249, attempt 1) failed on
`throughput_at_satellite_round_trip`: "download at 60 ms RTT: 14.0 Mbit/s
clean, 0.9 Mbit/s at 1% loss", under the 1.5 Mbit/s lossy floor. #1370 does not
touch the tunnel. The rerun of the same commit passed.

## What is known

- The harness runs both daemons, the shaped link and both ends on one thread,
  so a loaded runner slows the whole loop; the clean rate on the same run was
  the 14 Mbit/s the test's comment gives for 4 MiB buffers, so the link was
  not slow overall.
- 0.9 Mbit/s is the figure the comment gives for the build before congestion
  control. One occurrence does not show whether loss recovery stalls at random
  or the runner was starved during the lossy half.

## Next

If it fails again, record the run here and measure the lossy half alone on the
runner (several seeds) before touching the floor.

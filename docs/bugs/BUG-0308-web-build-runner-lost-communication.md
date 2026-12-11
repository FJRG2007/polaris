# BUG-0308: The web build lost its runner after an hour and held two pull requests back

- Area: CI
- Status: Fixed, watching
- Reported: 2026-12-04, found by the integrator watching CI
- Where: `.github/workflows/dashboard-ci.yml`, job `build`

## What happened

On the night of 2026-12-04 the `build` job of Dashboard CI stopped on two pull
requests at once: #1364 (run 47436176501) and #1365 (run 47435365973). Both sat
in `npm run build -w @polaris/web` for close to an hour with no output. #1364's
job then ended with GitHub's annotation "The hosted runner lost communication
with the server. Anything in your workflow that terminates the runner process,
starves it for CPU/Memory, or blocks its network access can cause this error."
and no log; #1365's was canceled by hand at 56 minutes and rerun.

The same job took 22 to 33 minutes on the other branches that ran it that
evening (#1366, #1367, #1369, #1363), so it is not every build.

## What is known

- The job adds a 12 GB swap file before building. A build that runs past the
  runner's memory into swap can slow down far enough that the runner stops
  answering, which is what the annotation describes. Not confirmed: the runner
  left no log to show memory use.
- BUG-0258 is the same kind of failure in the typecheck step, fixed with a heap
  cap there. The build step has no such cap of its own.

## Seen again

The first two jobs were rerun. Run 47444462742 the same night ended the same
way, so it is three times: 47436176501, 47435365973 and 47444462742. Green
builds took 21-36 minutes.

## Cause (most likely; no memory log survived to prove it)

How `next build` 15.5.28 (the version in `dashboard/package-lock.json`) spends
memory, read from its source (`next/dist`):

- The compile runs in one webpack build worker per compiler, one at a time
  (`build/webpack-build/index.js`, `numWorkers: 1`, `isolatedMemory: false`).
  It inherits `NODE_OPTIONS`, so it and the main process carry the 10 GB cap.
  During the compile the main process is mostly idle.
- "Collecting page data" and "Generating static pages" run in a pool of
  `getNumberOfWorkers(config)` processes (`build/index.js`): `experimental.cpus`,
  which defaults to cores - 1 (`server/config-shared.js`), so 3 on the 4-core
  runner. That pool is created with `isolatedMemory: true`, and
  `lib/worker.js` then deletes `--max-old-space-size` from the children's
  `NODE_OPTIONS`. Each worker gets Node's default heap (about 4 GB on a 16 GB
  machine), not 10 GB.
- `memoryBasedWorkersCount` does not help here: it computes
  `max(min(cpus, freemem / 1 GB), 4)`, at least 4 workers.
- Output tracing (`collectBuildTraces`) runs in the main process, which has the
  10 GB cap, while the static workers run (`parallelServerBuildTraces` is off
  outside compile mode, and the trace promise is awaited only at the end).

So the build's peak is the main process tracing beside three static workers,
each allowed about 4 GB, on a runner with 16 GB of RAM. That can go well past
RAM, and the 12 GB swap file means the kernel swaps rather than killing a
worker. The runner agent shares that machine and stops answering, which is the
annotation GitHub left. Several 10 GB heaps never coexist, because the static
workers do not get the 10 GB cap.

## Changed

- `dashboard/apps/web/next.config.mjs`: `POLARIS_BUILD_CPUS`, when set, becomes
  `experimental.cpus`. Unset (an operator's build, the image), Next picks as
  before. Next only honors a value that differs from its default, and 2 does
  on a 4-core runner.
- `.github/workflows/dashboard-ci.yml`, job `build`: the build sets
  `POLARIS_BUILD_CPUS=2`, one static worker fewer at the peak. That phase is a
  few minutes of a 21-36 minute build, so a third less parallelism there costs
  about a minute.
- The same step prints `free -m`, swap used, `/proc/pressure/memory` and the five
  largest processes by RSS before the build and every 60 s while it runs, from a
  loop in the step's own shell, so the lines stream live and survive a lost
  runner. The loop is killed when the step ends.
- The other builds of the same app on the same runners take the same cap:
  `dashboard-cache.yml`, `chat-e2ee-e2e.yml` and `polar-code-e2e.yml`.
- The main heap stays at 10 GB: the compile worker inherits it from the main
  process, and 6 GB was not enough for the compile.
- Editing `next.config.mjs` invalidates the webpack build cache (Next lists the
  config file in the cache's `buildDependencies`), so the first build of this
  change, and the first on main after it lands, compile cold.

## Verified

- The config loads with and without `POLARIS_BUILD_CPUS` (`cpus: 2` appears only
  when it is set), the workflows parse as YAML, and the sampler script was run
  under `bash -e -o pipefail` with stand-ins for `free` and `ps`: it prints the
  samples, does not fail the step, and stops when the build ends.
- Not yet: a build on a real runner. The next CI runs are the check. The sampler
  lines there show the peak and whether swap is still in use.

## After the change (2026-12-05)

- #1370, run 47463203061 attempt 2: "JavaScript heap out of memory" in the
  compile worker at 13.4 GB RSS. The branch predated #1374, so it built without
  the two-worker cap; green once main was merged in.
- #1378, run 47524970006: the `build` job hit GitHub's 60-minute limit in the
  Build step, with #1374 in the branch. The job log could not be downloaded
  afterwards, so the `[memory ...]` lines were not read. Rerun by merging main
  in (ccb91599c3). A second occurrence with the cap in place means the cap is
  not enough on its own.
- Main, "Polar Code end to end" run 47527016576 (1cff9b58f7): "The hosted
  runner lost communication with the server" after an hour in the "one Code
  session" job, which builds the web app with the same cap. Rerun.

## The real peak: the compile worker's cache (2026-12-05)

The `[memory ...]` lines answered the question the first change guessed at, and
the guess was wrong. Read from seven `build` jobs that day, green and failed
alike (jobs 145680912429, 145700880166, 145689377400, 145687512251,
145681700210, 145681496498, 145465017825):

- The largest process is always the first webpack compile worker
  (`next/dist/compiled/jest-worker/processChild.js`), the server compilation.
  It climbs from about 4 GB to 8-9 GB while modules build, jumps by several GB
  near the end of the compile, and peaks at 14.0-14.5 GB RSS while
  webpack writes its pack cache (the `PackFileCacheStrategy` warnings land
  there). Swap used reached 4.5-7.7 GB on every one of them, green builds
  included, so each build ran within a few hundred MB of the runner.
- The static generation workers `POLARIS_BUILD_CPUS` caps used about 1.3 GB
  each, and tracing ran with memory to spare. That cap did not touch the peak.
- In the failed one (#1370, run 47463203061) the same worker died at 8.3 GB of
  heap and 14.5 GB RSS, about 5 GB of it outside the heap: the cache's buffers.

Why: Next builds production with a filesystem cache whose
`maxMemoryGenerations` is `Infinity` (`next/dist/build/webpack-config.js`), so
every module, chunk and minified asset of the compile stays in memory as a
cache entry and is serialized at the end. The image build already proved it
(335a762214): on one tree with the same 10 GB heap the compile process peaked
at 14.7 GB with the cache and 8.3 GB without, and took 8.2 min instead of 9.7.
The CI builds kept the cache because it was restored between runs, but the warm
server compiles it bought took 9.6 to 19.8 minutes ("Compiled with warnings in
...") in those jobs, slower than that cold one, because they were swapping.

### Changed

- Every web build on a runner sets `POLARIS_BUILD_COMPILE_CACHE=off`, the switch
  the image build already uses (`next.config.mjs` sets `cache: false`):
  `dashboard-ci.yml` (job `build`), `chat-e2ee-e2e.yml` and `polar-code-e2e.yml`.
  The compiled output is the same; only the cache under `.next/cache` is no
  longer read or written.
- Those jobs no longer restore or save `.next/cache` (about 1 GB each way that
  nothing reads with the cache off), and `dashboard-cache.yml` no longer builds
  the web app to warm it; it still saves the built packages. The Next caches
  already saved on main expire after seven days unread.
- `dashboard-publish.yml` builds through `docker/Dockerfile`, which already
  turned the cache off, so it is unchanged.
- `POLARIS_BUILD_CPUS=2`, the 10 GB heap and the swap file stay: none of them is
  the problem, and the swap is what absorbs a peak the samples have not shown.
- `scripts/test/ci-cache-keys.test.mjs` fails if a workflow carries a Next
  cache again or builds the web app without the switch.

### Verified

- `next.config.mjs` returns `cache: false` from its webpack hook with the
  variable set and the filesystem cache without it; the workflows parse as YAML;
  the cache test passes, and fails when the switch is removed from one workflow.
- Not verified: a CI build with this change. The expectation, from the image
  build's measurement, is a compile worker near 8-9 GB with no swap, and a
  compile of about 8-10 minutes instead of 10-20. The `[memory ...]` lines of
  the first runs are the check.

## If it comes back

Read the `[memory ...]` lines before the log stops: which processes were
largest, how much swap was in use, and the pressure figure. If the compile
worker still passes 12 GB without the cache, look at what the server
compilation bundles (the jump at the end of its compile is chunking and
minification); `experimental.serverMinification: false` would cut that part but
changes the shipped server code, so it was not taken here. If the main process
is the large one during tracing, the next step is a smaller main heap; if the
static workers are, `POLARIS_BUILD_CPUS=1`.

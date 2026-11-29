# BUG-0099: Every page, the sign-in screen included, downloads all of the shared domain code before it can run

- Area: Performance (web)
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

The whole interface felt slow on a phone and over WiFi. Measured on
2026-11-29 from outside the house against the public address: the sign-in
screen asked for 40 scripts and stylesheets, 982 KB of JavaScript gzipped.
The largest, `chunks/3250-*.js`, was 1,076,454 bytes (347,955 gzipped) and
took between 0.43 s and 13 s to arrive on repeated tries; the same file from
the server itself arrived in 0.04-0.10 s every time.

## Cause

`@polaris/core` is built by tsup into one `dist/index.js` of 1.5 MB, and a
module cannot be split between pages: webpack keeps every export some page
uses, which across the whole app is all of them, so every page's first load
carried the whole module (`chunks/3250` begins with the package's full export
list). `dashboard/apps/web/next.config.mjs` resolved `@polaris/core` to that
file for the browser build.

## Changed

- The browser build resolves `@polaris/core` and each of its subpaths to the
  package's TypeScript source (one module per file) and marks that source free
  of side effects, so each page carries only the modules it reaches. The
  server build still uses `dist`.
- `packages/core/src/automation-schema.ts`: a default parameter's arrow body is
  wrapped in parentheses; Next's compiler refused `in` there unwrapped. No
  behaviour change.

After (production build of this branch): `/oauth/login` loads 32 scripts,
639 KB gzipped, down from 982 KB; the largest chunk it loads is 121 KB gzipped.

## Not Polaris's code

The rest of the slowness is the path, not the server. `polaris.fjrg2007.com`
resolves to the relay (194.164.169.157), which carries every request over its
tunnel to the house on Starlink. The sign-in page answered in 0.04 s on the
server and in 0.27-0.48 s at the public address, and large files intermittently
fell to about 36 KB/s, the signature of TCP carried inside TCP losing a
packet. A browser sends a page's requests over one HTTP/2 connection, so one
such stall holds every request on it.

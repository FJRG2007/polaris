# Brand pickers

A `Select` (from `@polaris/ui`) whose options name a brand - a search engine, a
cloud or DNS provider, a router, a streaming or chat service, a TV platform, a
coding agent - passes `searchable` so it is a search box however short the list
is (the default only searches from 12 options; see "Lists grow" in `CLAUDE.md`),
and gives each option an `icon` drawn from the shared mark files rather than a
redrawn one:

- `@polaris/ui`'s `account-downloads/brand-icons`, `model-marks`, `client-marks`
  and `service-marks` hold the vendor marks themselves.
- An app-local wrapper picks among them for one picker's own option set, e.g.
  `apps/web/src/components/dns-service-mark.tsx` (Network filter's blockable
  services) and `apps/web/src/components/router-brand-mark.tsx` (router brand
  pickers).

A brand with no sourced mark falls back to a neutral lucide icon, never a
look-alike.

An installed app (Cloud servers, Translate, ...) that draws one of the
`@polaris/ui` mark modules needs the dashboard to hand it over: add the module
to `MODULES` in both `apps/web/src/components/app-bundles/runtime.ts` (browser)
and `apps/web/src/lib/app-bundles/shared-server.ts` (server), or the app's
screen throws "The dashboard does not provide ... to apps". A mark module used
only inside the dashboard itself needs neither.

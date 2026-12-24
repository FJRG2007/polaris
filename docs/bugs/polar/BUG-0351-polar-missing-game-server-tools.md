# BUG-0351: Polar had no game server tools, and asked which server on a server's own page

- Area: Polar
- Status: Fixed
- Reported: 2026-12-08, by the owner
- Where: `dashboard/apps/web/src/lib/app-extensions/registry.ts`, `dashboard/apps/web/src/app/(app)/apps/installed/[id]/installed-screen.tsx`, `dashboard/apps/web/src/lib/polar/screen.ts`, `dashboard/apps/web/src/lib/polar/tool-relevance.ts`, `dashboard/apps/web/src/lib/polar/prompt.ts`

## What happened

On `/game-servers/<id>/console` the owner asked Polar to kill the withers near
him. `polaris_tools` with the category "games" answered
`{"categories":[],"matched":true}`; the only categories offered were polaris,
productivity, development, chat, files, mail, databases and stripe. Polar then
could not read the open tab and ended with "say yes and I'll do it".

## Cause

- `deliveredAppIds()` in `registry.ts` treats every runnable catalog id as an
  app delivered by the published catalog, whose code-built MCP tools and search
  providers are skipped in favor of its manifest. Since 377a17f02fa the runnable
  list is built from `listedCatalog()`, which also holds the image's own apps.
  So every app built into the image lost the tools it builds in code: game
  servers, places (home) and calendar. Finance and hospitality declare theirs in
  their manifest and were not affected.
- The game server page named its record "installed app", a kind with no reader,
  so `read_current_view` had nothing to read and Polar was never told the id on
  screen was the `serverId` the game tools take.

## What was changed

- `registry.ts`: the image's own apps (`carriedApps()`) are taken out of the
  delivered set, so they keep building their tools and search in code.
- `installed-screen.tsx` and `screen.ts`: a game server page names its record
  "game server", with the server's id.
- `tool-relevance.ts`: `read_current_view` reads a "game server" through
  `games_server_status`.
- `prompt.ts`: the `<screen>` rule says the open record's id is the one the
  tools need (a game server's is their `serverId`), and that when the message
  already says what to do Polar calls the tool, whose card asks for approval,
  instead of asking whether to go ahead.

## Verified

- `test/mcp/image-app-code-tools.test.ts` (new): `mcpTools()` holds
  `games_console`, and an owner's in-process connection lists it and finds it
  under `polaris_tools {category: "games"}`. Both tests fail without the
  `registry.ts` change.
- `test/polar/tool-relevance.test.ts`: an open game server is read by its id
  through `games_server_status`.
- MCP and Polar suites around the change pass with `--maxWorkers=1`
  (image-app tools, manifest tools/search/resources, search, places tools,
  automation tools, screen context, tool relevance, prompt, auto-update,
  runtime catalog/provides); `tsc --noEmit` for the web app is clean.

## Not verified

- Not exercised on a production image or in a container, and not with a live
  model: whether the model now acts without asking depends on the prompt and
  is not covered by a test.

## If it happens again

Call `polaris_tools` with no category from Polar: if an installed app's category
is missing, check whether its id is in `deliveredAppIds()` while its tools are
built in code rather than declared in its manifest.

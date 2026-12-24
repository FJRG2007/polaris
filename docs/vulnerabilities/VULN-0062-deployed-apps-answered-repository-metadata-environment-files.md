---
id: VULN-0062
title: Deployed apps answered repository metadata, environment files, source maps and database dumps left in the web root
status: fixed
severity: medium
cwe: CWE-538
stride: Information disclosure
location: dashboard/apps/web/src/lib/deploy/router.ts
component: deploy-edge
reachability: UNAUTHENTICATED
exploitability: TRIVIAL
confidence: 90
discovered: 2026-12-15
last_seen: 2026-12-15
fixed: 2026-12-15
fix_commit:
---

## Summary

A deployed app is a container built from somebody's repository. Static hosts serve what is in the web root, so `/.git/config`, `/.env`, `/db.sql`, `/site.zip` and `/*.js.map` answered 200 on any app that happened to carry them, to anybody who guessed the name. Nothing at the edge refused these paths.

## Root cause / data flow

`renderDynamicConfig` routed every hostname straight to the app. The only protection was whatever the image's own web server did.

## Impact

Disclosure of source history, credentials in environment files, database contents and original source through maps. Reaching it needs no account and one request per guessed name.

## Fix

Every routed app now gets a router of its own (`polaris-app-<id>-exposure`) at an explicit rank 8 above its app routers, refused with 403 by an `ipAllowList` of no address (`polaris-exposure-deny`), for the paths in `EXPOSURE_DENY_PATH` (`lib/deploy/exposure-deny.ts`): `.git/.svn/.hg/.bzr` at any depth, `.env*`, `.htpasswd`, `.htaccess`, `.npmrc`, `.netrc`, `.aws`, `.DS_Store`, `*.js.map`/`*.css.map`, `*.bak/.old/.orig/.swp` at the root, dumps and archives at the root only under a backup-like name (`db.sql`, `www.zip`, `backup-2024.tar.gz`, so `/release.zip` still reaches the app), `server-status` and `server-info`. A shared `polaris-exposure-headers` middleware, last in every app chain, removes `SourceMap` and `X-SourceMap` response headers. Both ride the same route file every publish already writes (through `writeDynamicFile`), so an existing install has them after its next route publish with no setup.

Residual: directory listings are produced by the app's own web server and cannot be recognized at the edge; an app that lists directories must turn that off in its image. Percent-encoded variants of the denied paths depend on how the installed Traefik matches the path; not exercised against a live edge.

## Test

`dashboard/apps/web/test/deploy/exposure-deny.test.ts` (refused and allowed paths, router per route, explicit priority, header middleware).

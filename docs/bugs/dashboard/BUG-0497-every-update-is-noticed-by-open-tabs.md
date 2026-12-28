# BUG-0497: An update is noticed by everyone signed in

- Area: dashboard
- Status: Fixed, watching
- Reported: 2026-12-28
- Where: dashboard/docker/Dockerfile, dashboard/apps/web/boot, dashboard/apps/web/src/lib/hard-navigation-guard.ts, dashboard/scripts/update.sh


## What was seen

Every update from Settings was visible to people with a tab open: the next save
failed or reloaded the page, screens reloaded on their own, and now and then a
request or the whole dashboard did not answer.

## Cause

The class is version skew: a tab outlives the server that drew it.

- Next names server actions with a key it makes anew for each build, so every
  release renamed every action.
- A new container served only its own `.next/static`.
- A `router.refresh()` answered by a newer build is a full page load in Next,
  and only a held page (call, unsaved work) was protected from it.
- When a release changed the edge labels, `update.sh` stopped the previous
  dashboard before the new one was healthy: downtime for its whole boot.
- The edge keeps a stopped backend for about a second; requests sent there failed.

## Fix

- A fixed build key for stable action ids; each deployment replaces it at run
  time with its own, kept on the data volume.
- The last builds' static files are kept on the data volume and served.
- A refresh on a page in sight never loads it; the update is taken out of sight
  or on the next navigation. A render that fails after that reloads when safe.
- `update.sh` retires nothing until the new container is healthy.
- Traefik retries a request that never reached a dashboard.

## Rule

Anything a browser holds across a release (action ids, file names, flight data)
must keep resolving after it, or be replaced only when nobody is looking.

## Still noticed

- A deploy or server terminal open in the old container is cut.
- The update that first ships this still renames every action once, and changes
  the edge labels, so its handover can drop routing for a few seconds.
- Actions whose file, name or arguments change still need the new build.

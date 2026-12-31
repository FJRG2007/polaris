# Mirrors

GitHub is the source of truth. A copy of the repository is kept on GitLab by
`.github/workflows/mirror.yml`, for the day GitHub is down, or the repository is
blocked, lost or emptied. Nothing is read back from the copy.

## What is copied

| What | Where on GitLab | When |
| --- | --- | --- |
| Every branch and tag | The project's repository | After every publish, and daily |
| Releases, notes and files | Releases, with the files in the package `releases/<tag>` | After every publish, and daily, after the tags |
| Issues, pull requests, comments, labels, milestones | Package `tracker/<date>`, one gzipped JSON lines file per list, the last 7 whole exports | Once a day, by the first run that gets through |
| Published images | The project's container registry, same digests | After every publish, and daily |
| App bundles, game worlds and image signatures | A package named after the image (app bundles and game worlds: `polaris-dashboard/<tag>`), with the original manifest: GitLab's registry refuses what is not an image ("manifest invalid") | After every publish, and daily |

A change that publishes no image waits for the daily run, or for one started by
hand. It does not run more often because each run adds checks to `main`'s newest
commit, and an installed server reads only the newest 100 of them to learn whether
it can update.

Not copied: the build cache, workflow runs and their artifacts, secrets, and the
commits of a pull request whose branch was deleted without being merged as is
(GitHub keeps those under `refs/pull/`, which is its own). Approvals and review
verdicts are not in the tracker either; review comments are.

## Turning it on

It does nothing until both of these exist in the GitHub repository:

1. Create a **public, empty** project on GitLab (no README). A GitLab account
   used for nothing else is best: the token below can do anything its account can.
2. In that account, create a personal access token with the scopes `api`,
   `write_repository`, `read_registry` and `write_registry`.
3. On GitHub, in Settings > Secrets and variables > Actions, add the variable
   `GITLAB_MIRROR_PROJECT` (`namespace/project`) and the secret
   `GITLAB_MIRROR_TOKEN`.
4. Run the Mirror workflow once by hand. The first run sends everything and is
   the long one.

Issues, merge requests, pipelines, the wiki and snippets are switched off on the
GitLab project by the workflow.

## What stops a bad day on GitHub from reaching the copy

A plain `git push --mirror` copies a disaster as faithfully as a release. So:

- `main` on the mirror only moves forward. If GitHub's no longer contains it, the
  run stops and changes nothing.
- A run that would delete more than 60 branches and tags, or a quarter of them if
  that is more, stops too. After a clean-up that was meant, run the workflow by
  hand with "Delete from the mirror even if...".
- Releases are not deleted when GitHub lists none, or when more than half went
  at once. An export of the tracker that shrank by half replaces nothing.
- Images are only ever added. A signature is deleted once no tag on the mirror
  names the build it signs, and only after a run that copied everything.

It does not protect against somebody who controls the GitHub repository and its
secrets: the token can write to the mirror. A clone kept offline does.

## When it fails

An issue titled "The GitLab mirror is not up to date" (or "...'s images...") is
opened, and closed by the next run that succeeds. The run's own check stays
green on purpose: it is reported on `main`'s newest commit, and a server that
builds its own image holds its update back while any check of that commit has
failed.

| Message | What to do |
| --- | --- |
| the mirror's token expires in N days | Create a new token and replace the secret. Mirroring goes on until it expires |
| the source's main does not contain the mirror's | `main` was rewritten. If that was meant, delete `main` protection on GitLab and push it by hand; if not, the mirror holds the good copy |
| N of the mirror's M refs are gone from the source | Run by hand with the deletion allowed, if it was meant |
| the token cannot see a project | The project was moved or deleted, or the token was revoked |

## Working from the copy

- Code: `git clone https://gitlab.com/<namespace>/<project>.git`
- Images: `registry.gitlab.com/<namespace>/<project>/polaris-dashboard:latest`,
  the same digest as `ghcr.io/fjrg2007/polaris-dashboard:latest`
- App bundles: download the files of the package `polaris-dashboard/<tag>` into a
  folder, then `skopeo copy --all --preserve-digests dir:<folder> docker://<registry>/<image>:<tag>`
  puts the bundle in any registry that takes it, with its original digest.
- To move back to a new GitHub repository: push that clone's branches and tags to
  it, and set its variable and secret again.

**Installed servers do not use the copy.** They update from GitHub and GHCR
alone. While those are down, a server keeps running what it runs and its update
check keeps its last answer (docs/update-resilience.md). Falling back would need:

- the mirror's address, which has to exist and be ours before any release names it;
- an authenticity check that does not rest on GitLab: a statement of the current
  commit and image digests signed with the key the app catalogue already uses, so
  that whoever controls the mirror cannot make a server run something else;
- a fallback that only ever moves forward from the running commit;
- a rollover exercised on a real Docker host, with GitHub and GHCR blocked.

## Why GitLab, and not the others

Checked on 2026-12-31.

| Host | Verdict |
| --- | --- |
| GitLab.com | Used. Free, 10 GiB per project, container and package registries outside that limit. Pulling from GitHub by itself is a paid feature, so the workflow pushes |
| Codeberg | No. Its terms exclude projects mostly written with generative AI tools, and it asks to be consulted above 750 MiB of git |
| Cursor Origin | No. Paid plans only, and public repositories are not documented |
| Software Heritage | A possible second copy of the code: an archive that takes git repositories and keeps them. It cannot be undone, so it is the owner's decision |
| Docker Hub | A possible second copy of the images. Unlimited public repositories, 100 anonymous pulls per 6 hours per address |

Builds stay on GitHub Actions. GitLab's free plan has 400 pipeline minutes a
month, which does not cover this repository's publishes; without GitHub, images
would be built on a machine of our own registered as a GitLab runner.

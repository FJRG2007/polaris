/**
 * Vercel-style auto-deploy without a public webhook. Webhooks cannot reach a LAN
 * install, and a Git server other than GitHub sends none here, so this polls the connected repos on an interval: for each
 * application with auto-deploy on, it reads the latest commit on the tracked
 * branch and deploys when the SHA changes (and the commit-message filter passes).
 * Deduped per repo+branch so many services on one repo cost a single API call.
 *
 * A service with watch paths costs one extra call, to compare what moved since it last
 * deployed. Only that service pays for it, and only when it has paths set.
 */

import { prisma } from "@polaris/db";
import { dataSaverActive } from "@/lib/backup-access";
import { trackedBranch } from "./branches";
import { reconcilePullRequestPreviews } from "./environments";
import type { CommitInfo } from "../github-service";
import { sourceRepository, type SourceRepository } from "./source-repository";
import { parseWatchPaths, shouldDeployForPaths } from "@polaris/deploy";
import { commitPassesFilter } from "./push-deploys";
import { deployOrHold, pollCiWaits } from "./ci-wait";
import { trackedTags, type RepoTag } from "./tags";
import { deployNewTag } from "./tag-deploys";
import { internetOffline } from "@/lib/offline/outbound-lookup";

const INTERVAL_MS = Number(process.env.POLARIS_AUTODEPLOY_POLL_MS) || 60_000;
let started = false;

/** One poll pass: deploy every auto-deploy app whose branch head has advanced. */
export async function pollAutoDeploys(): Promise<void> {
    const apps = await prisma.application.findMany({
        where: { autoDeploy: true, sourceType: { in: ["dockerfile", "nixpacks"] } },
        include: {
            environment: { include: { project: true } },
            ciWait: { select: { commitSha: true } }
        }
    });
    const repositories = new Map<string, Promise<SourceRepository | null>>();
    const commitCache = new Map<string, CommitInfo | null>();
    const tagCache = new Map<string, Promise<RepoTag[] | null>>();

    for (const app of apps) {
        let source: Record<string, unknown>;
        try {
            source = JSON.parse(app.sourceConfig);
        } catch {
            continue;
        }
        const repoUrl = typeof source.repoUrl === "string" ? source.repoUrl : "";
        const branch = repoUrl ? trackedBranch(app, app.environment) : "";
        const followsTags = repoUrl !== "" && trackedTags(app, app.environment) !== null;
        if (!branch && !followsTags) continue;

        // Keyed by who is asking as well as what is asked: a repository one
        // project owner reaches and another does not must not answer from a cache
        // filled on the first owner's behalf.
        const ownerId = app.environment.project.ownerId;
        const at = `${ownerId}:${repoUrl}`;
        const found = repositories.get(at) ?? sourceRepository(ownerId, repoUrl).catch(() => null);
        repositories.set(at, found);
        const repository = await found;
        if (!repository) continue;
        if (followsTags) {
            const tags = tagCache.get(at) ?? repository.tags();
            tagCache.set(at, tags);
            try {
                await deployNewTag(app, ownerId, repository, await tags);
            } catch {
                // Not remembered, so the next tick tries that tag again.
            }
            continue;
        }
        const key = `${ownerId}:${repository.name.toLowerCase()}@${branch}`;
        let latest = commitCache.get(key);
        if (latest === undefined) {
            latest = await repository.latestCommit(branch);
            commitCache.set(key, latest);
        }
        if (!latest || latest.sha === app.lastDeployedSha) continue;
        // Already held for CI: the wait settles it, not another look from here.
        if (app.waitForCi && app.ciWait?.commitSha === latest.sha) continue;

        // First sighting: baseline to the current head without deploying, so only a
        // genuinely new commit triggers a deploy (never a redeploy just for enabling).
        if (app.lastDeployedSha == null) {
            await prisma.application.update({
                where: { id: app.id },
                data: { lastDeployedSha: latest.sha }
            });
            continue;
        }
        if (!commitPassesFilter(latest.message, app.commitFilter)) continue;

        // Which files moved since this service last deployed - not since the previous
        // poll. A service that skipped the last three pushes still deploys when the
        // fourth touches it, because the range it is judged on grows until it does.
        const watch = parseWatchPaths(app.watchPaths);
        if (watch.length > 0) {
            const changed = await repository.changedFiles(app.lastDeployedSha, latest.sha);
            if (!shouldDeployForPaths(changed, watch)) {
                console.info(
                    `polaris: skipping auto-deploy of ${app.slug}; nothing it watches changed since ${app.lastDeployedSha.slice(0, 7)}`
                );
                continue;
            }
        }

        try {
            await deployOrHold(app, ownerId, {
                commitMessage: latest.message,
                commitSha: latest.sha,
                authorName: latest.authorName ?? undefined,
                authorAvatarUrl: latest.authorAvatarUrl ?? undefined,
                repoFullName: repository.name,
                branch
            });
        } catch {
            // The commit was handed back, so the next tick retries it.
        }
    }
}

/** Start the background poll loop (idempotent). Self-guarding: a failed tick only
 *  logs; the timer is unref'd so it never keeps the process alive on its own. */
export function startAutoDeployPoller(): void {
    if (started) return;
    started = true;
    const tick = (): void => {
        // Both halves ask GitHub. Offline, the breaker's own probe says when it is
        // back, and the next tick after that catches up.
        if (internetOffline()) return;
        // On backup access the data saver holds builds and pulls until it is over.
        void dataSaverActive()
            .then((saver) => (saver ? undefined : pollAutoDeploys()))
            .catch((error) => console.error("polaris: auto-deploy poll failed:", error))
            // Pushes held for CI whose check events never arrived - every LAN
            // install, and any delivery GitHub dropped.
            .then(() => pollCiWaits())
            .catch((error) => console.error("polaris: wait-for-CI poll failed:", error))
            // Previews ride the same tick: an install GitHub cannot reach has no
            // other way to hear that a pull request opened or closed.
            .then(() => reconcilePullRequestPreviews())
            .catch((error) => console.error("polaris: preview reconcile failed:", error));
    };
    setInterval(tick, INTERVAL_MS).unref?.();
    // First pass shortly after boot, once the server has settled.
    setTimeout(tick, 15_000).unref?.();
}

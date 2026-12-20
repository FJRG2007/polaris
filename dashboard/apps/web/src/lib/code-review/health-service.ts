/**
 * Gathers what `codeReviewIssues` decides on: this person's enabled repositories,
 * their latest runs, the pause, when GitHub last spoke, and - for an
 * administrator - what GitHub says about the App's webhook.
 */

import { prisma } from "@polaris/db";
import { readAgentPause } from "@/lib/agents/agent-pause";
import { listAgentRepos } from "@/lib/agents/agent-repo-service";
import { providersFor } from "@/lib/agents/model-keys";
import { publicAppUrl } from "@/lib/domain-service";
import { appWebhookStatus, githubWebhookUrl } from "@/lib/github-service";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { readWebhookSeen, readWebhookWatchingSince } from "@/lib/code-review/webhook-seen";
import { codeReviewIssues, type HealthIssue } from "@/lib/code-review/health";

export async function readCodeReviewIssues(
    user: Parameters<typeof polarShelfOrg>[0] & { isAdmin: boolean }
): Promise<HealthIssue[]> {
    const org = await polarShelfOrg(user);
    const repos = (await listAgentRepos(user.id, org)).filter((repo) => repo.enabled);
    if (repos.length === 0) return [];
    const ids = repos.map((repo) => repo.id);
    const [oldest, runs, pause, lastEventAt, watchingSince, providers, hook, base] =
        await Promise.all([
            prisma.agentRepo.aggregate({ where: { id: { in: ids } }, _min: { createdAt: true } }),
            prisma.agentRun.findMany({
                where: { repoId: { in: ids }, trigger: { not: "manual" } },
                orderBy: { createdAt: "desc" },
                take: 5,
                select: { state: true, failureKind: true, createdAt: true, model: true }
            }),
            readAgentPause(user.id),
            readWebhookSeen(),
            readWebhookWatchingSince().catch(() => new Date()),
            providersFor(user.id).catch(() => []),
            // The App's webhook is the instance's, so only its administrator is told about it.
            user.isAdmin ? appWebhookStatus() : Promise.resolve(null),
            publicAppUrl().catch(() => null)
        ]);
    return codeReviewIssues({
        now: new Date(),
        enabledRepos: repos.length,
        enabledSince:
            oldest._min.createdAt && oldest._min.createdAt > watchingSince
                ? oldest._min.createdAt
                : watchingSince,
        lastEventAt,
        webhook: hook ? { ...hook, expectedUrl: base ? githubWebhookUrl(base) : null } : null,
        pause,
        runs,
        hasModel: providers.length > 0
    });
}

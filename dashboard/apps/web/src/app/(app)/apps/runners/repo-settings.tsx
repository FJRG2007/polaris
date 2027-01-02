import { Suspense } from "react";
import { Keep } from "./kept";
import { CiKept } from "./ci-card";
import { CiSection } from "./ci-section";
import { RepoSettingsView, type SettingsFacts } from "./repo-settings-view";
import { listCiRepos } from "@/lib/runners/ci-repos";
import type { RunnerRepoPolicy } from "@polaris/core";
import { listRunnerSecrets } from "@/lib/runners/runner-secrets";
import { listRunnerRepos } from "@/lib/runners/runner-repo-config";

const samePolicy = (a: RunnerRepoPolicy, b: RunnerRepoPolicy) =>
    a.allowForks === b.allowForks &&
    a.allowPublic === b.allowPublic &&
    a.secrets === b.secrets &&
    a.events.length === b.events.length &&
    a.events.every((event) => b.events.includes(event));

/**
 * Everything one repository is allowed to do and carries, once, however many
 * pools serve it. Pools that already decide differently are each shown, so the
 * difference is seen rather than overwritten.
 */
export async function RepoSettings({ ownerId, repoKey }: { ownerId: string; repoKey: string }) {
    const [pools, ci] = await Promise.all([
        listRunnerRepos(ownerId),
        listCiRepos(ownerId)
    ]);
    const serving = pools.flatMap((pool) => {
        const repo = pool.repos.find((entry) => entry.key === repoKey);
        return repo ? [{ ...pool, repo }] : [];
    });
    const first = serving[0];
    if (!first) return null;
    const uniform = serving.every((entry) => samePolicy(entry.repo.policy, first.repo.policy));
    // Why nothing runs, or what the secrets are exposed to, from whichever pool says it.
    const shared = {
        ...first.repo,
        refusal: serving.find((entry) => entry.repo.refusal)?.repo.refusal ?? null,
        warning: serving.find((entry) => entry.repo.warning)?.repo.warning ?? null
    };
    const poolName = (entry: (typeof serving)[number]) =>
        entry.hostName ? `${entry.poolName} - ${entry.hostName}` : entry.poolName;
    const secretPools = await Promise.all(
        serving.map(async (entry) => ({
            id: entry.poolId,
            name: entry.poolName,
            perRepo: entry.repo.perRepo,
            targets: [repoKey],
            secrets: (await listRunnerSecrets(entry.poolId, ownerId)).filter(
                (secret) => secret.scopeKey === "" || secret.scopeKey === repoKey
            )
        }))
    );
    const ciRepo = ci.find((entry) => entry.key === repoKey);

    const view: SettingsFacts = {
        cards: uniform
            ? [
                  {
                      id: JSON.stringify(first.repo.policy),
                      poolIds: serving.map((entry) => entry.poolId),
                      repo: shared,
                      heading: serving.map(poolName).join(", ")
                  }
              ]
            : serving.map((entry) => ({
                  id: `${entry.poolId}:${JSON.stringify(entry.repo.policy)}`,
                  poolIds: [entry.poolId],
                  repo: entry.repo,
                  heading: poolName(entry)
              })),
        shared: serving.length > 1 ? { count: serving.length, uniform } : null,
        secretPools
    };

    return (
        <>
            <Keep name={`settings.${repoKey}`} value={view} />
            <RepoSettingsView
                facts={view}
                ci={
                    ciRepo ? (
                        <Suspense fallback={<CiKept repoKey={repoKey} />}>
                            <CiSection repo={ciRepo} />
                        </Suspense>
                    ) : null
                }
            />
        </>
    );
}

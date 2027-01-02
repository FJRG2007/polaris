import { Keep } from "./kept";
import { Suspense } from "react";
import { stateOf } from "./state";
import { SetupKept } from "./setup-list";
import { SetupPath } from "./setup-path";
import { AutoRefresh } from "./auto-refresh";
import { pageOf, type FrontRepo } from "./front";
import { requirePermission } from "@/lib/session";
import { listRuns } from "@/lib/runners/actions-api";
import { lastRunReads } from "@/lib/runners/screen-cache";
import { listServedRepos } from "@/lib/runners/served-repos";
import { actionsHealth } from "@/lib/runners/actions-health";
import { FrontView, LastRunKept, LastRunView, type LastRunFacts } from "./front-view";

export const dynamic = "force-dynamic";

/**
 * The repositories the runners serve, one row each however many pools serve it.
 * The rows come from the database and paint at once; each one's last run streams
 * into its own place, from the last answer GitHub gave.
 */
export default async function RunnersPage({
    searchParams
}: {
    searchParams: Promise<{ q?: string; page?: string }>;
}) {
    const user = await requirePermission("system.manage");
    const [served, asked] = await Promise.all([listServedRepos(user.id), searchParams]);
    const repos: FrontRepo[] = served.map(({ key, repo, running, queued, pools }) => ({
        key,
        repo,
        running,
        queued,
        up: pools.some((pool) => pool.up),
        trouble: actionsHealth(key).level !== "ok"
    }));
    const lastRuns = Object.fromEntries(
        pageOf(repos, asked).shown.flatMap((entry) => {
            if (!entry.repo) return [];
            const owner = entry.key.slice(0, entry.key.indexOf("/"));
            const slot = (
                <Suspense key={entry.key} fallback={<LastRunKept repo={entry.key} />}>
                    <LastRun owner={owner} repo={entry.repo} />
                </Suspense>
            );
            return [[entry.key, slot] as const];
        })
    );

    return (
        <>
            <Keep name="front" value={repos} />
            <FrontView
                repos={repos}
                asked={asked}
                lastRuns={lastRuns}
                setup={
                    <>
                        <AutoRefresh />
                        <Suspense fallback={<SetupKept />}>
                            <SetupPath ownerId={user.id} />
                        </Suspense>
                    </>
                }
            />
        </>
    );
}

async function LastRun({ owner, repo }: { owner: string; repo: string }) {
    const key = `${owner}/${repo}`;
    const answer = await lastRunReads.get(key, () => listRuns({ owner, repo }, { perPage: 1 }, 60_000));
    if (!answer) return <LastRunKept repo={key} />;
    const run = answer.data?.runs[0];
    const facts: LastRunFacts = !answer.data
        ? { problem: answer.problem }
        : { run: run ? { state: stateOf(run.status, run.conclusion), subject: run.subject } : null };
    return (
        <>
            <Keep name={`last.${key}`} value={facts} />
            <LastRunView facts={facts} />
        </>
    );
}

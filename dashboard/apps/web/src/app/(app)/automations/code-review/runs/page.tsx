import { z } from "zod";
import { PageHeader } from "@polaris/ui";
import { RunsView } from "./runs-view";
import { readAgentPause } from "@/lib/agents/agent-pause";
import { requirePermission, sessionCan } from "@/lib/session";
import { listAgentRepos } from "@/lib/agents/agent-repo-service";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { getAgentRun, listAgentRuns } from "@/lib/agents/agent-run-service";
import { getTranslations } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

const runIdSchema = z.string().uuid();

export default async function AgentRunsPage({
    searchParams
}: {
    searchParams: Promise<{ run?: string | string[] }>;
}) {
    const user = await requirePermission("agents.read");
    const named = runIdSchema.safeParse((await searchParams).run);
    const runId = named.success ? named.data : null;
    const t = await getTranslations("agents");
    const [runs, repos, pause, canManage] = await Promise.all([
        listAgentRuns(user.id, { limit: 100 }),
        polarShelfOrg(user).then((org) => listAgentRepos(user.id, org)),
        readAgentPause(user.id),
        sessionCan(user, "agents.manage")
    ]);

    const older =
        runId && !runs.some((run) => run.id === runId) ? await getAgentRun(user.id, runId) : null;

    return (
        <>
            <PageHeader title={t("pages.runsTitle")} description={t("pages.runs")} />
            <RunsView
                runs={older ? [...runs, older] : runs}
                selectedId={runId}
                repos={repos.filter((repo) => repo.enabled).map((repo) => repo.repoFullName)}
                pause={pause}
                canManage={canManage}
            />
        </>
    );
}

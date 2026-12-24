import { z } from "zod";
import { RunsView } from "./runs-view";
import { PageHead } from "../page-head";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { getTranslations } from "@/lib/i18n/request";
import { readAgentPause } from "@/lib/agents/agent-pause";
import { requirePermission, sessionCan } from "@/lib/session";
import { listAgentRepos } from "@/lib/agents/agent-repo-service";

export const dynamic = "force-dynamic";

export default async function AgentRunsPage({
    searchParams
}: {
    searchParams: Promise<{ run?: string | string[] }>;
}) {
    const user = await requirePermission("agents.read");
    const [t, { run }, repos, pause, canManage] = await Promise.all([
        getTranslations("agents"),
        searchParams,
        polarShelfOrg(user).then((org) => listAgentRepos(user.id, org)),
        readAgentPause(user.id),
        sessionCan(user, "agents.manage")
    ]);
    // A notification's link opens on its own run.
    const runId = z.string().uuid().safeParse(run).data ?? null;

    return (
        <div data-wide="" className="flex min-w-0 flex-col gap-4">
            <PageHead title={t("pages.runsTitle")} description={t("pages.runs")} />
            <RunsView
                key={runId ?? ""}
                repos={repos
                    .filter((repo) => repo.enabled)
                    .map((repo) => ({ id: repo.id, name: repo.repoFullName }))}
                pause={pause}
                canManage={canManage}
                runId={runId}
            />
        </div>
    );
}

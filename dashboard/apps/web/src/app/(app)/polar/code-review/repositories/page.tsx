/** The repositories code review is connected to, and the weekly security
 *  analysis over them. */

import { redirect } from "next/navigation";
import { requireCodeReviewAccess } from "../access";
import { repoPath } from "./[repoId]/sections";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { RepositoriesView } from "../repositories-view";
import { listAgentRepos } from "@/lib/agents/agent-repo-service";
import { securityStates } from "@/lib/code-review/security-analysis";

export const dynamic = "force-dynamic";

export default async function Page({
    searchParams
}: {
    searchParams: Promise<{ repo?: string | string[] }>;
}) {
    const { user, canManage } = await requireCodeReviewAccess();
    const [{ repo: named }, repos] = await Promise.all([
        searchParams,
        polarShelfOrg(user).then((org) => listAgentRepos(user.id, org))
    ]);
    // An address naming a repository (`?repo=owner/name`) lands on its page.
    const wanted = typeof named === "string" ? named.trim().toLowerCase() : "";
    const target = wanted
        ? repos.find((row) => row.repoFullName.toLowerCase() === wanted)
        : undefined;
    if (target) redirect(repoPath(target.id));
    const enabled = repos.filter((repo) => repo.enabled);
    const states = await securityStates(enabled.map((repo) => repo.id));
    return (
        <RepositoriesView
            canManage={canManage}
            securityRows={enabled.map((repo) => ({
                id: repo.id,
                name: repo.repoFullName,
                choice: states[repo.id]?.choice ?? "off",
                lastRunAt: states[repo.id]?.lastRunAt ?? null
            }))}
        />
    );
}

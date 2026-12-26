/** The repositories code review is connected to. Each one's settings, its
 *  security analysis included, are on its own page. */

import { redirect } from "next/navigation";
import { requireCodeReviewAccess } from "../access";
import { repoPath } from "./[repoId]/sections";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { RepositoriesView } from "../repositories-view";
import { listAgentRepos } from "@/lib/agents/agent-repo-service";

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
    return <RepositoriesView canManage={canManage} />;
}

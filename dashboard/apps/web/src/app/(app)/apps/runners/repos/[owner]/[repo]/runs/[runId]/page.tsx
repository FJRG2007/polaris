import { RunView } from "./run-view";
import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/session";
import { findServedRepo } from "@/lib/runners/served-repos";

export const dynamic = "force-dynamic";

export default async function RunnerRunPage({
    params
}: {
    params: Promise<{ owner: string; repo: string; runId: string }>;
}) {
    const user = await requirePermission("system.manage");
    const { owner, repo, runId } = await params;
    const key = `${decodeURIComponent(owner)}/${decodeURIComponent(repo)}`;
    const id = Number(runId);
    if (!Number.isSafeInteger(id) || id <= 0 || !(await findServedRepo(user.id, key))) notFound();
    return <RunView key={`${key}/${id}`} repo={key} runId={id} />;
}

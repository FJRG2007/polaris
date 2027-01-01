/**
 * GitHub-hosted jobs, as the webhook reports them. They count against the GitHub
 * member of a group, move a rotating group on, and a starved or unserved one
 * puts that member on cooldown.
 */

import { prisma } from "@polaris/db";
import { targetKey } from "../runner-scope";
import { hostedNext, noteHostedJob } from "./hosted-state";
import { CI_HOSTED_STARVED_MS, ciMembersSchema, cooldownUntil } from "@polaris/core";

export interface HostedJobEvent {
    readonly id?: number;
    readonly labels?: readonly string[];
    readonly runner_name?: string | null;
    readonly conclusion?: string | null;
    readonly created_at?: string;
    readonly started_at?: string;
    readonly completed_at?: string;
}

const isHosted = (labels: readonly string[] = []) => labels.some((label) => label.startsWith("ubuntu-"));

/** The groups of the pools that serve this repository. */
async function groupsServing(key: string) {
    return prisma.ciBackendGroup.findMany({
        where: { pools: { some: { targets: { some: { key } } } } },
        select: { id: true, members: true },
        take: 20
    });
}

/** Pass over every GitHub member of the groups serving this repository. */
export async function coolHosted(key: string, now = Date.now()): Promise<void> {
    const ids = (await groupsServing(key)).flatMap((group) => {
        const members = ciMembersSchema.safeParse(group.members);
        return members.success
            ? members.data.flatMap((member) => (member.kind === "backend" ? [member.id] : []))
            : [];
    });
    if (ids.length === 0) return;
    await prisma.ciBackend.updateMany({
        where: { id: { in: ids }, provider: "github" },
        data: { lastFailure: "start", cooldownUntil: new Date(cooldownUntil("start", now)) }
    });
}

export async function recordHostedJob(action: string, repository: string, job: HostedJobEvent): Promise<void> {
    if (!job.id || !isHosted(job.labels)) return;
    const [owner = "", repo = ""] = repository.split("/");
    const key = targetKey(owner, repo);
    const waited = (to?: string) => Date.parse(to ?? "") - Date.parse(job.created_at ?? "");

    if (action === "in_progress") {
        noteHostedJob(key, job.id, true);
        if (waited(job.started_at) >= CI_HOSTED_STARVED_MS) return coolHosted(key);
        if (!hostedNext(key)) return;
        const groups = await groupsServing(key);
        await prisma.ciBackendGroup.updateMany({
            where: { id: { in: groups.map((group) => group.id) } },
            data: { turn: { increment: 1 } }
        });
    } else if (action === "completed") {
        noteHostedJob(key, job.id, false);
        const unserved = job.conclusion === "cancelled" && !job.runner_name;
        if (unserved && waited(job.completed_at) >= CI_HOSTED_STARVED_MS) await coolHosted(key);
    }
}

/**
 * Which waiting runs may start: none of a disabled repository, and none of an
 * owner whose automatic runs are paused, unless somebody asked for that run by
 * hand (pressed Try now, or opened it while the pause was already on). Asked in the query, so runs that cannot start never fill a batch and
 * hold up anybody else's.
 *
 * Server-only.
 */

import { AGENT_TRIGGERS } from "@polaris/core";
import { prisma, type Prisma } from "@polaris/db";
import { pauseStops, readAgentPause } from "@/lib/agents/agent-pause";

/** The triggers a paused account still starts. */
const UNPAUSED_TRIGGERS = AGENT_TRIGGERS.filter((trigger) => !pauseStops(trigger));

/** The owners with such runs waiting whose automatic runs are paused, and since when. */
async function pausedOwners(
    waiting: Prisma.AgentRunWhereInput
): Promise<{ ownerId: string; since: Date }[]> {
    const owners = await prisma.agentRepo.findMany({
        where: { enabled: true, runs: { some: waiting } },
        distinct: ["ownerId"],
        select: { ownerId: true }
    });
    const pauses = await Promise.all(owners.map((owner) => readAgentPause(owner.ownerId)));
    return owners.flatMap(({ ownerId }, index) => {
        const pause = pauses[index];
        return pause ? [{ ownerId, since: new Date(pause.since) }] : [];
    });
}

/** `waiting`, narrowed to the runs that may start. */
export async function startableRuns(waiting: Prisma.AgentRunWhereInput) {
    const paused = await pausedOwners(waiting);
    return {
        ...waiting,
        repo: { enabled: true },
        OR: [
            { trigger: { in: UNPAUSED_TRIGGERS } },
            { holdForced: true },
            { repo: { ownerId: { notIn: paused.map((owner) => owner.ownerId) } } },
            // Only a run somebody pressed for is opened during a pause, so one
            // done again since it began is that press.
            ...paused.map(({ ownerId, since }) => ({
                repo: { ownerId },
                parentRunId: { not: null },
                createdAt: { gte: since }
            }))
        ]
    } satisfies Prisma.AgentRunWhereInput;
}

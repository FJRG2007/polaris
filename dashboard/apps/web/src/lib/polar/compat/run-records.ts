/**
 * What a repository run's calls through the gateway leave on its row
 * (`AgentRun`). Best-effort: a write that fails never fails the call.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { PLAN_LIMIT_MESSAGE } from "@/lib/polar/provider-failure";

const LIVE = ["queued", "running"];

/** Add one call's tokens to the run's totals. A runtime that reports its own
 *  totals overwrites them (`workflow-run` route). */
export async function addRunTokens(runId: string, input: number, output: number): Promise<void> {
    try {
        // An increment of an empty column stays empty.
        await prisma.agentRun.updateMany({ where: { id: runId, tokensIn: null }, data: { tokensIn: 0 } });
        await prisma.agentRun.updateMany({ where: { id: runId, tokensOut: null }, data: { tokensOut: 0 } });
        await prisma.agentRun.updateMany({
            where: { id: runId },
            data: { tokensIn: { increment: input }, tokensOut: { increment: output } }
        });
    } catch (error) {
        console.error("polar api: run tokens not recorded", error instanceof Error ? error.message : error);
    }
}

/** Write why the run has no model to spend, while it is still going. */
export async function noteRunLimit(runId: string, message: string): Promise<void> {
    try {
        await prisma.agentRun.updateMany({ where: { id: runId, state: { in: LIVE } }, data: { error: message } });
    } catch (error) {
        console.error("polar api: run limit not noted", error instanceof Error ? error.message : error);
    }
}

/** Whether the run's stored error is the plan limit the gateway noted. */
export async function notedRunLimit(runId: string): Promise<boolean> {
    try {
        const row = await prisma.agentRun.findUnique({ where: { id: runId }, select: { error: true } });
        return row?.error?.startsWith(PLAN_LIMIT_MESSAGE) === true;
    } catch {
        return false;
    }
}

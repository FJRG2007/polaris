/**
 * Answering what an agent held back. Only the person the run was for answers;
 * an approved call runs once, as them, still under the agent's rules and their
 * permissions as they are now. Server-only.
 */

import { z } from "zod";
import { alwaysOnDb } from "./db";
import { agentForUser } from "./access";

export type AnswerRefusal = "not_found" | "gone" | "failed";

export async function answerApproval(
    userId: string,
    approvalId: string,
    approve: boolean
): Promise<AnswerRefusal | null> {
    if (!z.string().uuid().safeParse(approvalId).success) return "not_found";
    const db = alwaysOnDb();
    const row = await db.polarAgentApproval.findFirst({ where: { id: approvalId, userId } });
    if (!row) return "not_found";
    // Sharing withdrawn since the call was held: nothing runs.
    const found = await agentForUser(userId, row.agentId);
    if (!found) return "not_found";
    const claimed = await db.polarAgentApproval.updateMany({
        where: { id: row.id, status: "pending" },
        data: { status: approve ? "approved" : "denied", answeredAt: new Date() }
    });
    if (claimed.count === 0) return "gone";
    if (!approve) return null;
    let ok = false;
    let result = "";
    try {
        // A proposal of a look around is not a call: accepting it asks the
        // agent to do it, in a run of its own.
        ({ ok, result } =
            row.tool === "proposal"
                ? await accept(userId, found.agent.id, row)
                : await runHeld(userId, found.agent, row));
    } catch (error) {
        console.error(`polar: an approved call of the agent ${row.agentId} failed:`, error);
    }
    await db.polarAgentApproval.updateMany({
        where: { id: row.id },
        data: { status: ok ? "done" : "failed", result: result.slice(0, 2_000) }
    });
    await note(userId, row, result).catch((error: unknown) =>
        console.error(`polar: could not note an approved call of the agent ${row.agentId}:`, error)
    );
    return ok ? null : "failed";
}

async function accept(
    userId: string,
    agentId: string,
    row: import("./db").ApprovalRecord
): Promise<{ ok: boolean; result: string }> {
    const { askAgent } = await import("./service");
    const { work } = z.object({ work: z.string() }).catch({ work: row.title }).parse(row.input);
    const asked = await askAgent(userId, agentId, `You proposed this and it was accepted. ${row.title}\n\n${work}`);
    return "refused" in asked
        ? { ok: false, result: `Not started: ${asked.refused}.` }
        : { ok: true, result: "Started." };
}

/** What the call said, added to the run's chat. */
async function note(
    userId: string,
    row: import("./db").ApprovalRecord,
    result: string
): Promise<void> {
    const run = await alwaysOnDb().polarAgentRun.findFirst({ where: { id: row.runId } });
    if (!run?.threadId) return;
    const { savePolarMessages } = await import("@/lib/polar/threads");
    await savePolarMessages(
        userId,
        run.threadId,
        [
            {
                id: `approval-${row.id}`,
                role: "assistant",
                parts: [{ type: "text", text: `${row.title}: ${result.slice(0, 2_000)}` }]
            }
        ],
        () => `run-${run.id}-answer`
    );
}

async function runHeld(
    userId: string,
    agent: import("./db").AgentRecord,
    row: import("./db").ApprovalRecord
): Promise<{ ok: boolean; result: string }> {
    const [{ actingUser }, { polarAccessFor }, plan, { agentToolkit }, { PLAIN_TURN }] =
        await Promise.all([
            import("@/lib/mcp/acting-user"),
            import("@/lib/polar/access"),
            import("@/lib/polar/turn-plan"),
            import("./toolkit"),
            import("@/lib/polar/automatic")
        ]);
    const user = await actingUser(userId);
    const access = user ? await polarAccessFor(userId) : null;
    if (!user || !access?.use) return { ok: false, result: "" };
    // A model is only needed to know which web tools exist and for hooks.
    const planned = await plan.planPolarTurn(
        userId,
        await plan.lastPolarChoice(userId),
        PLAIN_TURN,
        access
    );
    const resolved = typeof planned === "string" ? planned : planned.resolved;
    if (typeof resolved === "string") return { ok: false, result: "" };
    const run = await alwaysOnDb().polarAgentRun.findFirst({ where: { id: row.runId } });
    const toolkit = await agentToolkit({
        agent,
        user,
        access,
        resolved,
        threadId: run?.threadId ?? row.runId
    });
    const tool = toolkit.tools[row.tool];
    if (!tool?.execute) return { ok: false, result: "" };
    const output = (await tool.execute(
        row.input as never,
        { toolCallId: row.id, messages: [] } as never
    )) as { ok?: boolean; text?: string } | undefined;
    return {
        ok: output?.ok !== false,
        result: typeof output?.text === "string" ? output.text : JSON.stringify(output ?? null)
    };
}

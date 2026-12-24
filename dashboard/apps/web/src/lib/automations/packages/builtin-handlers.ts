/**
 * The `builtin` actions of Polaris's own packages, run in-process as the
 * automation's run-as account.
 *
 * `mcp:<tool>` calls one of Polaris's own tools through the in-process
 * connection an assistant inside Polaris uses: the account's own scopes, the
 * tool's own input parse, its record checks and its refusal sentence. A tool
 * the account may not use is "not offered" and the step is refused.
 */

import * as core from "@polaris/core";
import { StepError, StepRefusal, type NodeIo } from "../types";

async function callerFor(io: NodeIo) {
    const [{ actingUser }, { polarCaller }, { connectInProcess }] = await Promise.all([
        import("@/lib/mcp/acting-user"),
        import("@/lib/polar/tools"),
        import("@/lib/mcp/in-process")
    ]);
    const user = await actingUser(io.actor.id);
    if (!user) throw new StepRefusal("runAsGone");
    return { user, connection: connectInProcess(await polarCaller(user)) };
}

async function callTool(io: NodeIo, name: string, args: Record<string, unknown>): Promise<unknown> {
    const { connection } = await callerFor(io);
    const outcome = await connection.call(name, args);
    if (outcome.kind === "missing") throw new StepRefusal("appStepForbidden");
    if (outcome.kind === "invalid") throw new StepError("packageInput", { said: outcome.message.slice(0, 300) });
    if (!outcome.ok) throw new StepError("packageRefused", { said: outcome.text.slice(0, 300) });
    return outcome.structured ?? { text: outcome.text.slice(0, 4_000) };
}

/** Send as the run-as account, from the mailbox named or its first one. */
async function sendEmail(io: NodeIo, input: Record<string, unknown>): Promise<unknown> {
    let accountId = typeof input.accountId === "string" ? input.accountId : "";
    if (!accountId) {
        const listed = (await callTool(io, "mail_mailboxes", {})) as { mailboxes?: { id: string }[] } | null;
        accountId = listed?.mailboxes?.[0]?.id ?? "";
        if (!accountId) throw new StepError("packageRefused", { said: "The account this runs as has no mailbox linked in Mail." });
    }
    const { accountId: _ignored, ...rest } = input;
    return callTool(io, "mail_send", { ...rest, accountId });
}

/** An empty document in Docs, owned by the run-as account, as the Docs screen creates one. */
async function createDocument(io: NodeIo, input: Record<string, unknown>): Promise<unknown> {
    const { user } = await callerFor(io);
    const { sessionCan } = await import("@/lib/session");
    if (!(await sessionCan(user, "office.use"))) throw new StepRefusal("appStepForbidden");
    const parsed = core.officeCreateSchema.safeParse({ kind: input.kind, title: input.title ?? "" });
    if (!parsed.success) throw new StepError("packageInput", { field: "kind" });
    const [office, { recordAudit }] = await Promise.all([import("@/lib/office/documents"), import("@/lib/audit-service")]);
    const id = await office.createDocument({ id: user.id }, { ...parsed.data, orgId: null });
    await recordAudit({
        actorId: user.id,
        action: "office.create",
        targetType: "officeDocument",
        targetId: id,
        metadata: { kind: parsed.data.kind, orgId: null, automationId: io.automationId }
    });
    return { id };
}

export async function runBuiltin(handler: string, input: Record<string, unknown>, io: NodeIo): Promise<unknown> {
    if (handler.startsWith("mcp:")) return callTool(io, handler.slice(4), input);
    if (handler === "email.send") return sendEmail(io, input);
    if (handler === "office.create") return createDocument(io, input);
    console.error(`polaris: automation package handler ${handler} does not exist`);
    throw new StepError("packageMissing");
}

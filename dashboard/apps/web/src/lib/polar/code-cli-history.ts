/**
 * The conversations a CLI kept on a Code session's machine, as the
 * `/api/polar/code/cli-history` route asks for them: listed, searched, read and
 * carried on in the session.
 *
 * Only the person who started the session, as `code-machine`: its machine's
 * home holds what their own terminal there can already read.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { recordAudit } from "@/lib/audit-service";
import * as history from "@/lib/agents/cli-history";
import { getTranslations } from "@/lib/i18n/request";
import { userHasManage, type SessionUser } from "@/lib/session";
import { transcriptDecoder } from "@/lib/agents/transcript-decoders";
import { continueConversation, runInSession } from "@/lib/agents/session-runtime";
import { readTranscript, readableTranscriptPath } from "@/lib/agents/session-transcript";
import { sessionPlacement, recordSessionConversation } from "@/lib/agents/session-service";

const sessionId = z.string().uuid();
const conversation = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const cliHistoryQuerySchema = z.object({
    sessionId,
    /** Reads this conversation; the list when absent. */
    id: conversation.optional(),
    /** Where in the file the reading goes on. */
    from: z.coerce.number().int().min(0).optional(),
    q: z.string().max(history.SEARCH_MAX).optional(),
    page: z.coerce.number().int().min(0).max(history.CLI_HISTORY_MOST).optional()
});

export const cliContinueSchema = z.object({ sessionId, id: conversation });

export interface CliMessage {
    role: "user" | "agent";
    text: string;
}

export type CliHistoryAnswer =
    | {
          kind: "list";
          rows: (history.CliConversation & { command: string })[];
          more: boolean;
          /** The conversation the session is on now. */
          current: string | null;
      }
    | { kind: "read"; messages: CliMessage[]; next: number; more: boolean }
    | { error: string };

async function reach(user: SessionUser, id: string, level: "read" | "manage") {
    if (!(await userHasManage(user, level === "manage" ? "agents.manage" : "agents.read"))) return null;
    const row = await prisma.agentSession.findFirst({
        where: { id, startedById: user.id },
        select: { vendorSessionId: true }
    });
    const placement = row ? await sessionPlacement(id) : null;
    return row && placement ? { row, placement } : null;
}

export async function cliHistoryRead(user: SessionUser, raw: unknown): Promise<CliHistoryAnswer> {
    const t = await getTranslations("polar");
    const parsed = cliHistoryQuerySchema.safeParse(raw);
    if (!parsed.success) return { error: t("code.cliHistory.errors.invalid") };
    const input = parsed.data;
    const found = await reach(user, input.sessionId, "read");
    if (!found) return { error: t("code.cliHistory.errors.notYours") };
    const cli = history.historyCli(found.placement.cli);
    if (!cli || found.placement.place === "computer") return { error: t("code.cliHistory.errors.unsupported") };
    if (core.isSessionOver(found.placement.state)) return { error: t("code.cliHistory.errors.ended") };
    const run = async (script: string) => (await runInSession(input.sessionId, script)).output;
    try {
        if (!input.id) {
            const script = history.listScript(cli, input.page ?? 0, input.q?.trim() ?? "");
            const list = history.parseList(cli, await run(script));
            return {
                kind: "list",
                more: list.more,
                current: found.row.vendorSessionId,
                rows: list.rows.map((row) => ({ ...row, command: history.terminalResume(cli, row.id, row.folder) }))
            };
        }
        const file = history.parseFound(await run(history.findScript(cli, input.id)));
        const decode = transcriptDecoder(cli);
        if (!file || !decode || !readableTranscriptPath(file.path))
            return { error: t("code.cliHistory.errors.gone") };
        const read = await readTranscript(file.path, input.from ?? 0, run, { maxChunks: 4 });
        if (read.kind !== "ok") return { error: t("code.cliHistory.errors.unreadable") };
        const messages = read.lines.flatMap((line) =>
            decode(line.text).flatMap((row): CliMessage[] =>
                row.kind === "text" && row.role !== "system" ? [{ role: row.role, text: row.body }] : []
            )
        );
        return { kind: "read", messages, next: read.next, more: read.more };
    } catch (error) {
        console.error(`[agent-session] ${input.sessionId}: the CLI's history could not be read:`, error);
        return { error: t("code.cliHistory.errors.unreadable") };
    }
}

/** Carries a conversation on in the session's terminal, unless somebody has it. */
export async function cliHistoryContinue(user: SessionUser, raw: unknown): Promise<{ error?: string }> {
    const t = await getTranslations("polar");
    const parsed = cliContinueSchema.safeParse(raw);
    if (!parsed.success) return { error: t("code.cliHistory.errors.invalid") };
    const input = parsed.data;
    const found = await reach(user, input.sessionId, "manage");
    if (!found) return { error: t("code.cliHistory.errors.notYours") };
    const { placement, row } = found;
    const cli = history.historyCli(placement.cli);
    if (!cli || placement.place === "computer") return { error: t("code.cliHistory.errors.unsupported") };
    if (core.isSessionOver(placement.state)) return { error: t("code.cliHistory.errors.ended") };
    if (row.vendorSessionId === input.id) return { error: t("code.cliHistory.errors.already") };
    if (placement.surface === "chat") return { error: t("code.cliHistory.errors.chat") };
    if (placement.state === "working") return { error: t("code.cliHistory.errors.working") };
    const held = await prisma.agentSession.findFirst({
        where: {
            vendorSessionId: input.id,
            id: { not: input.sessionId },
            state: { in: core.AGENT_SESSION_STATES.filter((state) => !core.isSessionOver(state)) }
        },
        select: { id: true }
    });
    if (held) return { error: t("code.cliHistory.errors.held") };
    try {
        const run = async (script: string) => (await runInSession(input.sessionId, script)).output;
        const file = history.parseFound(await run(history.findScript(cli, input.id)));
        if (!file || !readableTranscriptPath(file.path)) return { error: t("code.cliHistory.errors.gone") };
        // Claude Code only finds a conversation from the folder it was held in.
        if (cli === "claude" && file.folder && placement.workdir && file.folder !== placement.workdir)
            return { error: t("code.cliHistory.errors.folder", { folder: file.folder }) };
        if (file.age < history.IN_USE_SECONDS || (await run(history.heldScript(input.id))).includes("held"))
            return { error: t("code.cliHistory.errors.held") };
        await continueConversation(input.sessionId, input.id);
        await recordSessionConversation(input.sessionId, { vendorSessionId: input.id, transcriptPath: file.path });
    } catch (error) {
        console.error(`[agent-session] ${input.sessionId}: the conversation was not continued:`, error);
        return { error: t("code.cliHistory.errors.failed") };
    }
    await recordAudit({
        actorId: user.id,
        action: "agent.session.prompt",
        targetType: "agent.session",
        targetId: input.sessionId,
        metadata: { continued: input.id }
    });
    return {};
}

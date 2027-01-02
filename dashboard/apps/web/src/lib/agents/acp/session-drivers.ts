/**
 * The process's Chat drivers, one per session, on the real session and
 * machine: an ACP driver for an agent with an ACP binding, the app-server
 * driver for Codex (`codex/session-driver.ts`). Held on `globalThis` so a
 * reloaded module in development does not open a second connection beside
 * the first.
 */

import { prisma, type Prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { acpBinding, usesAppServer } from "./providers";
import { helpProbe } from "../codex/protocol";
import { withAgentPath } from "../session-commands";
import { touchSession } from "../session-live";
import { sessionDrafts } from "../session-drafts";
import { storeHistoryRows } from "../session-history";
import { ACP_KIND_TOOLS, acpRiskInputs, optionFor, sessionPermissionHandler } from "./approvals";
import { shellQuote } from "../session-hooks";
import {
    noteChatConversation,
    runInSession,
    sessionAcpPipe,
    sessionMcpFile,
    startAcpAgent
} from "../session-runtime";
import { acpSignalCommand } from "./pipe-commands";
import { AcpSessionDriver, ASK_WAIT_MS, type DriverDeps } from "./session-driver";
import { awaitPermission, openPermissionRequest } from "../session-permissions";
import { CodexSessionDriver, type CodexDriverDeps } from "../codex/session-driver";
import { handoffFor } from "../session-handoff-service";
import { RESUME_REFUSED_NOTICE } from "../session-handoff";
import {
    addSessionMessage,
    recordSessionConversation,
    recordReportedMode,
    recordSessionEvents,
    resolveSessionEnigma,
    sessionViewById
} from "../session-service";

/**
 * Whether the person gave this session full access and its agent has no mode of
 * its own for it, so Polaris is what stops it asking. An agent that has one
 * (Claude Code) is in that mode already, and what it still asks is a question.
 */
async function fullAccessHere(sessionId: string): Promise<boolean> {
    const session = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { cli: true, permissionMode: true }
    });
    return session?.permissionMode === "full" && !acpBinding(session.cli)?.modes.full;
}

/**
 * The session's own conversation as a summary, for an agent that would not
 * reopen it, with one notice line on the thread. The summary itself is never a
 * row: it travels in front of the next prompt, and `withoutHandoff` strips it
 * from any transcript row that echoes it back.
 */
async function summaryForRefusedResume(sessionId: string): Promise<string | null> {
    const session = await sessionViewById(sessionId);
    if (!session) return null;
    const { note } = await handoffFor(session, {
        kind: "restore",
        targetCli: session.cli,
        withFile: false
    });
    await addSessionMessage(sessionId, "system", RESUME_REFUSED_NOTICE);
    return note;
}

/**
 * What follows a Chat turn's end, as the hook ingest does for a terminal
 * session's `turn.end` (`session-hook-ingest.ts`): the account's turn is
 * counted, then the queue's next message goes, or the goal is judged. Loaded
 * when used: the queue reaches back into the runtime that holds these drivers.
 */
async function afterTurnEnd(sessionId: string): Promise<void> {
    const [{ noteTurnFinished }, { deliverNextQueued }, { settleTurn }] = await Promise.all([
        import("../account-rotation"),
        import("../session-prompt-queue"),
        import("../session-finish")
    ]);
    await noteTurnFinished(sessionId);
    if (!(await deliverNextQueued(sessionId))) await settleTurn(sessionId);
}

const SETTINGS = {
    model: true,
    effort: true,
    fast: true,
    place: true,
    unattended: true,
    permissionMode: true
} as const;

/**
 * The mode a Chat runs in: the one picked for the session, else the terminal's
 * own rule (`polarisAppliesAutonomy`) - no prompts in a container Polaris made,
 * and the agent's own default on somebody's server or where Enigma settles it.
 */
async function chatMode(
    sessionId: string,
    row: { cli: string; place: string; unattended: boolean | null; permissionMode: string | null }
): Promise<core.SessionPermissionMode | null> {
    const picked = core.sessionPermissionMode(row.permissionMode);
    if (picked) return picked;
    const place = row.place as core.AgentSessionPlace;
    if (!core.agentRunsUnattended(place, row.unattended)) return null;
    const { enabled } = await resolveSessionEnigma(sessionId);
    return core.polarisAppliesAutonomy(place, row.unattended, enabled && core.enigmaSettlesAutonomy(row.cli)) ? "full" : null;
}

/** A question for the person, as the session's card: answered at once, in
 *  nobody's name, where the work was left to finish on its own. */
const askPerson: NonNullable<DriverDeps["ask"]> = async (sessionId, request, signal) => {
    const { unattendedAnswer } = await import("../session-finish");
    const alone = await unattendedAnswer(sessionId, "questions");
    if (alone) return alone;
    const id = await openPermissionRequest(sessionId, {
        tool: request.tool,
        detail: request.detail,
        suggestions: null,
        input: request.input as Prisma.InputJsonValue,
        carriesReason: request.carriesReason
    });
    return awaitPermission(id, sessionId, ASK_WAIT_MS, signal);
};

const deps: DriverDeps = {
    async session(sessionId) {
        const row = await prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: {
                cli: true,
                workdir: true,
                vendorSessionId: true,
                ...SETTINGS
            }
        });
        const binding = row ? acpBinding(row.cli) : null;
        if (!row || !binding || !row.workdir) return null;
        return {
            binding,
            workdir: row.workdir,
            vendorSessionId: core.isVendorSessionId(row.vendorSessionId)
                ? row.vendorSessionId
                : null,
            settings: {
                model: row.model,
                effort: row.effort,
                fast: row.fast,
                mode: await chatMode(sessionId, row)
            }
        };
    },
    // Read when it is called: this module loads on screens that never do.
    recordMode: (sessionId, mode) => recordReportedMode(sessionId, mode),
    async notice(sessionId, text) {
        await addSessionMessage(sessionId, "system", text);
    },
    async version(sessionId, binary) {
        const result = await runInSession(
            sessionId,
            withAgentPath(`${shellQuote(binary)} --version 2>/dev/null | head -c 200`)
        );
        return result.code === 0 ? result.output : null;
    },
    async mcpFile(sessionId) {
        const row = await prisma.agentSession.findUnique({ where: { id: sessionId }, select: { cli: true } });
        // Claude's launcher hands it the same file (CLAUDE_CHAT_SCRIPT).
        return !row || row.cli === "claude" ? null : sessionMcpFile(sessionId);
    },
    start: startAcpAgent,
    resumeRefused: summaryForRefusedResume,
    pipe: sessionAcpPipe,
    storeRows: storeHistoryRows,
    recordEvents: (sessionId, events) => recordSessionEvents(sessionId, events),
    async recordVendorId(sessionId, vendorSessionId) {
        // An id the Resume button could not type is not kept; the next
        // reconnect then opens a new conversation instead of a wrong one.
        if (!core.isVendorSessionId(vendorSessionId)) return;
        await recordSessionConversation(sessionId, { vendorSessionId, transcriptPath: null });
        // The terminal, when it takes the session back, resumes this one.
        await noteChatConversation(sessionId, vendorSessionId);
    },
    async recordCommands(sessionId, commands) {
        await prisma.agentSession.updateMany({
            where: { id: sessionId },
            data: { agentCommands: commands.map((command) => ({ ...command })) }
        });
    },
    permission(sessionId) {
        const ask = sessionPermissionHandler(sessionId);
        return async (request, signal) => {
            const { unattendedPermission } = await import("../session-finish");
            const call = request.toolCall;
            const tool = ACP_KIND_TOOLS[call.kind ?? ""] ?? "";
            if (await fullAccessHere(sessionId)) return optionFor("allow", request.options);
            let status: "allow" | "deny" | null = null;
            for (const input of acpRiskInputs(call)) {
                const alone = await unattendedPermission(sessionId, tool, input);
                if (!alone) return ask(request, signal);
                status = alone.status;
                if (status === "deny") break;
            }
            return status ? optionFor(status, request.options) : ask(request, signal);
        };
    },
    ask: askPerson,
    async signal(sessionId, signal) {
        await runInSession(sessionId, acpSignalCommand(signal));
    },
    turnEnded: afterTurnEnd,
    touch: touchSession,
    drafts: sessionDrafts,
    log(message, error) {
        console.error(`[agent-session] ${message}`, ...(error === undefined ? [] : [error]));
    }
};

const codexDeps: CodexDriverDeps = {
    async session(sessionId) {
        const row = await prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: { workdir: true, vendorSessionId: true, ...SETTINGS }
        });
        if (!row || !row.workdir) return null;
        return {
            workdir: row.workdir,
            vendorSessionId: core.isVendorSessionId(row.vendorSessionId)
                ? row.vendorSessionId
                : null,
            model: row.model,
            fast: row.fast,
            // With none picked, somebody's own server is asked before anything
            // leaves the checkout, as its terminal asks.
            mode:
                core.sessionPermissionMode(row.permissionMode) ??
                (core.agentRunsUnattended(row.place as core.AgentSessionPlace, row.unattended)
                    ? null
                    : "auto")
        };
    },
    async help(sessionId) {
        const result = await runInSession(sessionId, withAgentPath(helpProbe(shellQuote)));
        return result.code === 0 ? result.output : null;
    },
    mcpFile: sessionMcpFile,
    question: askPerson,
    start: startAcpAgent,
    resumeRefused: summaryForRefusedResume,
    pipe: sessionAcpPipe,
    storeRows: storeHistoryRows,
    recordEvents: deps.recordEvents,
    recordVendorId: deps.recordVendorId,
    async ask(sessionId, prompt, signal) {
        const { unattendedPermission } = await import("../session-finish");
        const alone = await (prompt.tool === "shell"
            ? unattendedPermission(sessionId, "Bash", { command: prompt.command })
            : prompt.input
              ? unattendedPermission(sessionId, prompt.tool, prompt.input)
              : unattendedPermission(
                  sessionId,
                  prompt.inside ? "Edit" : "",
                  // Codex does not name the files, only that they are its own.
                  { file_path: "patch" }
              ));
        if (alone) return alone.status;
        const id = await openPermissionRequest(sessionId, {
            tool: prompt.tool,
            detail: prompt.detail,
            suggestions: null
        });
        return (await awaitPermission(id, sessionId, undefined, signal)).status;
    },
    turnEnded: afterTurnEnd,
    async turnFailed(sessionId, message) {
        const { handleTurnFailure } = await import("../account-rotation");
        await handleTurnFailure(sessionId, { error: "", message }, null);
    },
    touch: touchSession,
    drafts: sessionDrafts,
    log: deps.log
};

/** What a session's Chat asks of its driver, whichever protocol is behind it. */
export interface ChatDriver {
    readonly busy: boolean;
    prompt(text: string): Promise<void>;
    /** Deliver a message into the running turn; false when it was not. */
    steer(text: string): Promise<boolean>;
    /** Stop the running turn; whether a stop reached the agent. */
    cancel(): Promise<boolean>;
    setMode(mode: core.SessionPermissionMode): Promise<void>;
    close(): void;
}

const registry = globalThis as unknown as { __polarisAcpDrivers?: Map<string, ChatDriver> };
const drivers = (registry.__polarisAcpDrivers ??= new Map<string, ChatDriver>());

/** The session's driver, made on first use: Codex's app-server for Codex,
 *  ACP for every other agent. */
export function acpDriver(sessionId: string, cli: string): ChatDriver {
    let driver = drivers.get(sessionId);
    if (!driver) {
        driver = usesAppServer(cli)
            ? new CodexSessionDriver(sessionId, codexDeps)
            : new AcpSessionDriver(sessionId, deps);
        drivers.set(sessionId, driver);
    }
    return driver;
}

/** Close and forget the session's driver, if it has one. */
export function closeAcpDriver(sessionId: string): void {
    drivers.get(sessionId)?.close();
    drivers.delete(sessionId);
}

/**
 * Polar Code sessions placed on "This computer": the starter's own PC, through
 * its runner (`docs/runner-protocol.md`).
 *
 * The session is the same row, the same events, messages and permission
 * requests as a container session, so the screens read it unchanged. What
 * differs is only how a command reaches the agent: instead of a command over
 * the daemon or SSH, each one is a protocol frame sent to the runner
 * (`computer-commands.ts`), wherever its socket is.
 *
 * A runner that is not connected refuses with a `SessionRefusal`, whose text
 * is the one sentence the session screen shows. Server-only.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { computerFor } from "./computer-service";
import { appBaseUrl } from "@/lib/domain-service";
import { polarPreferences } from "@/lib/polar/preferences";
import { readerWords } from "@/lib/i18n/reader-words";
import { sendToRunner, type RunnerCommand } from "./computer-commands";
import { SessionRefusal, sessionVendorId, type SessionView } from "@/lib/agents/session-service";
import { nativeRunnerLaunch } from "@/lib/agents/native-launch";
import { nativeBundleFacts } from "@/lib/polar/native/bundle";

/** The terminal size a session starts at, before anybody opens it. */
const START_COLS = 120;
const START_ROWS = 40;

async function offline(name: string): Promise<SessionRefusal> {
    const t = await readerWords("agents");
    return new SessionRefusal(t("text.computerOffline", { name }));
}

/** The runner a computer session is on. */
async function runnerOf(sessionId: string): Promise<{ runnerId: string; ownerId: string } | null> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { runnerId: true, startedById: true, place: true }
    });
    if (!row || row.place !== "computer" || !row.runnerId || !row.startedById) return null;
    return { runnerId: row.runnerId, ownerId: row.startedById };
}

/** Send a command to a computer session's runner, or refuse in words. */
async function command(sessionId: string, frame: RunnerCommand): Promise<void> {
    const where = await runnerOf(sessionId);
    if (!where) throw new Error("That session is not on a computer.");
    const computer = await computerFor(where.ownerId, where.runnerId);
    if (!computer) throw new SessionRefusal((await readerWords("agents"))("text.computerGone"));
    if (!computer.online || !(await sendToRunner(where.runnerId, frame))) throw await offline(computer.name);
}

/** The `session.start` frame for a session. Pure, so it is asserted. */
export function startFrame(
    session: Pick<
        SessionView,
        "id" | "cli" | "command" | "modelChoice" | "effort" | "permissionMode" | "repoFullName" | "branch" | "baseRef"
    > & { readonly localFolder?: string },
    token: string,
    base: string,
    prompt: string | null,
    /** The person's subagent sizing (`subagents/sizing.ts`); null for each default. */
    sizing: { workflowSize: string | null; maxAgents: number | null } = {
        workflowSize: null,
        maxAgents: null
    },
    /** For Polaris's own agent: its bundle and launch variables
     *  (`nativeRunnerLaunch`). Only ever sent to a runner that announced
     *  `native-agent`. */
    native: core.RunnerNativeLaunch | null = null,
    /** The conversation a session started again reopens. */
    resume: string | null = null
): core.ServerCommand {
    return {
        type: "session.start",
        sessionId: session.id,
        cli: session.cli,
        command: session.command,
        model: session.modelChoice?.model ?? null,
        effort: session.effort,
        permissionMode: session.permissionMode ? core.runnerPermissionMode(session.permissionMode) : null,
        // A folder the person chose on that computer wins: the runner checks
        // it against its own list before it works there.
        repository: session.localFolder
            ? { kind: "path", path: session.localFolder.slice(0, 1000) }
            : session.repoFullName
            ? {
                  kind: "clone",
                  url: `https://github.com/${session.repoFullName}.git`,
                  fullName: session.repoFullName
              }
            : { kind: "none" },
        branch: session.repoFullName ? session.branch : "",
        baseRef: session.baseRef,
        worktree: Boolean(session.repoFullName) && !session.localFolder,
        prompt: prompt ? prompt.slice(0, core.RUNNER_LIMITS.promptChars) : null,
        report: {
            url: `${base.replace(/\/+$/, "")}/api/agents/sessions/${session.id}/events`,
            token
        },
        cols: START_COLS,
        rows: START_ROWS,
        workflowSize: (core.WORKFLOW_SIZE_GUIDELINES as readonly string[]).includes(sizing.workflowSize ?? "")
            ? (sizing.workflowSize as (typeof core.WORKFLOW_SIZE_GUIDELINES)[number])
            : null,
        maxAgents: sizing.maxAgents,
        ...(native ? { native } : {}),
        ...(resume ? { resume } : {})
    };
}

/**
 * Polaris's own agent's launch for a computer session, or the sentence that
 * says why it cannot start there: a desktop app from before it (no
 * `native-agent`), or an instance whose bundle was not built. Null for any
 * other engine.
 */
async function nativeLaunchFor(
    session: SessionView,
    token: string,
    base: string,
    computer: { readonly name: string; readonly nativeAgent: boolean }
): Promise<core.RunnerNativeLaunch | null> {
    if (session.cli !== core.NATIVE_AGENT_CLI) return null;
    const t = await readerWords("polar");
    if (!computer.nativeAgent) throw new SessionRefusal(t("nativeLaunch.refusedOnComputer", { name: computer.name }));
    const bundle = await nativeBundleFacts();
    if (!bundle) throw new SessionRefusal(t("nativeLaunch.notBuilt"));
    return nativeRunnerLaunch(
        {
            baseUrl: base,
            sessionId: session.id,
            token,
            modelChoice: session.modelChoice,
            effort: session.effort,
            repoFullName: session.repoFullName
        },
        bundle
    );
}

/** Start a session on its computer. The runner answers `session.started` with
 *  where it runs; the first prompt follows through `promptOnComputer`. */
export async function startOnComputer(session: SessionView, token: string): Promise<void> {
    const where = await runnerOf(session.id);
    if (!where) throw new SessionRefusal((await readerWords("agents"))("text.computerGone"));
    const computer = await computerFor(where.ownerId, where.runnerId);
    if (!computer) throw new SessionRefusal((await readerWords("agents"))("text.computerGone"));
    if (!computer.online) throw await offline(computer.name);
    const base = await appBaseUrl();
    const native = await nativeLaunchFor(session, token, base, computer);
    const settings = session.ownerId ? await polarPreferences(session.ownerId).catch(() => null) : null;
    const frame = startFrame(
        session,
        token,
        base,
        null,
        {
            workflowSize: settings?.workflowSize ?? null,
            maxAgents: settings?.maxConcurrentAgents ?? null
        },
        native,
        await sessionVendorId(session.id)
    );
    if (!(await sendToRunner(where.runnerId, frame))) throw await offline(computer.name);
}

export function promptOnComputer(sessionId: string, text: string): Promise<void> {
    return command(sessionId, { type: "prompt", sessionId, text: text.slice(0, core.RUNNER_LIMITS.promptChars) });
}

export function interruptOnComputer(sessionId: string): Promise<void> {
    return command(sessionId, { type: "interrupt", sessionId });
}

/** Ask the runner to end the session. Best effort: the session is already
 *  recorded as stopped, and an offline computer ends it when it next sees it
 *  is gone. */
export async function stopOnComputer(sessionId: string): Promise<void> {
    await command(sessionId, { type: "session.stop", sessionId }).catch(() => undefined);
}

export function settingsOnComputer(
    sessionId: string,
    settings: {
        permissionMode?: core.SessionPermissionMode;
        model?: string;
        effort?: core.AgentEffortLevel;
    }
): Promise<void> {
    const { permissionMode, ...rest } = settings;
    return command(sessionId, {
        type: "session.settings",
        sessionId,
        ...rest,
        ...(permissionMode ? { permissionMode: core.runnerPermissionMode(permissionMode) } : {})
    });
}

/**
 * "Claude (your subscription)" turns run on the Polaris server, for a person
 * with no computer of theirs online: Claude Code driven by the official Claude
 * Agent SDK (`server-runtime.ts`), signed in with the same stored Claude
 * subscription a Polar Code session signs in with (`signinSecretFor`), with
 * the same options, tools and event mapping the desktop runner uses
 * (`claude-agent.ts`). It yields the runner's own event vocabulary, so
 * `model.ts` streams, approves, saves and fails it exactly as a turn run on a
 * computer.
 *
 * Each turn gets an empty home of its own, removed when it ends, and an
 * environment holding nothing of the server's: Claude Code has none of its own
 * tools here, only Polaris's over MCP on a token minted for the turn, and the
 * MCP route grants what the person holds at each call.
 *
 * An approval ends the stream it arrived on, as on a computer: the turn waits
 * here, parked for `TURN_IDLE_MS`, and the answer the screen sends back
 * resumes it. The SDK call lives in this process, so the answer has to reach
 * the node that holds the turn; one that reaches another node ends the turn
 * with `failed`, the same as a runner turn whose computer went away.
 *
 * Server-only.
 */

import { join } from "node:path";
import * as core from "@polaris/core";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { isSignInRefusal } from "@/lib/agents/signin-refusal";
import { TURN_IDLE_MS } from "@/lib/polar/claude-subscription/turns";
import type { PreparedSdk } from "@/lib/polar/claude-subscription/server-runtime";
import {
    chatPrompt,
    claudeChatOptions,
    claudeFailureCode,
    mapClaudeMessage,
    type ChatEvent
} from "@/lib/polar/claude-subscription/claude-agent";

/** The variable Claude Code reads a subscription token from
 *  (`claude setup-token`), the one a Code session is handed. */
export const SUBSCRIPTION_ENV = "CLAUDE_CODE_OAUTH_TOKEN";

/** What a server turn needs from the world. Tests replace it. */
export interface ServerTurnDeps {
    /** The SDK and Claude Code, or null when they could not be prepared. */
    prepare(): Promise<PreparedSdk | null>;
    /** The person's stored subscription token, or null for none. `account` is the
     *  sign-in row to spend; absent, the first by priority. */
    token(userId: string, account?: string): Promise<string | null>;
    /** The row `token` would spend, and resting it once Claude refused it. */
    spending?(userId: string, account?: string): Promise<string | null>;
    refused?(accountId: string): Promise<void>;
}

async function defaultDeps(): Promise<ServerTurnDeps> {
    const [{ prepareServerSdk }, { signinSecretFor, signinRowFor }, { restRefusedAccount }] =
        await Promise.all([
            import("@/lib/polar/claude-subscription/server-runtime"),
            import("@/lib/agents/model-keys"),
            import("@/lib/agents/signin-refusal")
        ]);
    return {
        prepare: prepareServerSdk,
        token: (userId, account) => signinSecretFor(userId, SUBSCRIPTION_ENV, account),
        spending: async (userId, account) =>
            (await signinRowFor(userId, SUBSCRIPTION_ENV, account))?.id ?? null,
        refused: (accountId) => restRefusedAccount(accountId)
    };
}

type PermissionResult =
    | { behavior: "allow"; updatedInput: Record<string, unknown> }
    | { behavior: "deny"; message: string };

interface ServerTurn {
    readonly userId: string;
    readonly abort: AbortController;
    readonly approvals: Map<string, (allow: boolean) => void>;
    readonly queue: core.RunnerChatEvent[];
    wake: (() => void) | null;
    parked: ReturnType<typeof setTimeout> | null;
    cancelled: boolean;
    done: boolean;
}

const serverTurns = new Map<string, ServerTurn>();

/** Whether this node holds a server turn with this id, waiting on an answer. */
export function holdsServerTurn(turnId: string): boolean {
    return serverTurns.has(turnId);
}

export interface ServerTurnInput {
    readonly userId: string;
    readonly turnId: string;
    readonly model: string | null;
    readonly system: string;
    readonly messages: { role: "user" | "assistant"; text: string }[];
    readonly effort: core.AgentEffortLevel | null;
    readonly mcp: { url: string; token: string } | null;
    readonly signal?: AbortSignal;
    /** The sign-in row whose token the turn spends; absent, the first by priority. */
    readonly account?: string;
    /** The person's answers to a turn that stopped at an approval. */
    readonly resume?: { readonly answers: readonly { approvalId: string; allow: boolean }[] };
}

/** The environment Claude Code runs with: its home, a path to find the
 *  system's tools, the token, and the telemetry switches every Polaris
 *  machine sets. Nothing of the server's own. Null when the token holds a
 *  character no environment value may. Pure. */
export function turnEnv(
    token: string,
    home: string,
    path = process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"
): Record<string, string> | null {
    const trimmed = token.trim();
    if (!trimmed || core.hasControlCharacter(trimmed)) return null;
    return {
        HOME: home,
        PATH: path,
        [SUBSCRIPTION_ENV]: trimmed,
        DO_NOT_TRACK: "1",
        DISABLE_TELEMETRY: "1",
        DISABLE_ERROR_REPORTING: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1"
    };
}

function cancel(turn: ServerTurn): void {
    turn.cancelled = true;
    for (const resolve of turn.approvals.values()) resolve(false);
    turn.approvals.clear();
    turn.abort.abort();
}

function park(turnId: string, turn: ServerTurn): void {
    if (turn.parked) clearTimeout(turn.parked);
    turn.parked = setTimeout(() => {
        if (serverTurns.get(turnId) !== turn) return;
        serverTurns.delete(turnId);
        cancel(turn);
    }, TURN_IDLE_MS);
    turn.parked.unref?.();
}

/** Keep a turn's rate limit for the usage screens. Never fails the turn. */
async function notePlanLimit(
    userId: string,
    account: string | undefined,
    info: unknown
): Promise<void> {
    try {
        const { noteClaudeRateEvent } = await import("@/lib/polar/plan-usage/service");
        await noteClaudeRateEvent(userId, account, info);
    } catch (error) {
        console.warn(
            "[plan-usage] could not keep a turn's limit:",
            error instanceof Error ? error.message : "unknown"
        );
    }
}

/** Whether one SDK message is Claude refusing the token. Pure. */
function refusedBy(message: Parameters<typeof mapClaudeMessage>[0]): boolean {
    if (message.parent_tool_use_id) return false;
    if (message.type === "assistant")
        return message.error === "authentication_failed" || message.error === "oauth_org_not_allowed";
    if (message.type !== "result" || !message.is_error) return false;
    return message.api_error_status === 401 || isSignInRefusal(message.result);
}

/** Drive the SDK for one turn, pushing every event onto the turn's queue. */
async function drive(
    turnId: string,
    turn: ServerTurn,
    input: ServerTurnInput,
    deps: ServerTurnDeps
): Promise<void> {
    const emit = (event: ChatEvent) => {
        if (turn.done) return;
        if (event.kind === "finish" || event.kind === "error") turn.done = true;
        turn.queue.push(event as core.RunnerChatEvent);
        turn.wake?.();
    };
    let home: string | null = null;
    let spent: string | null = null;
    // Claude refusing the token rests that account, so another of theirs is
    // taken first. Only its own words for that: "log in" elsewhere is not one.
    const noteRefusal = async (refused: boolean) => {
        if (!refused || !spent || turn.cancelled) return;
        await deps.refused?.(spent).catch(() => undefined);
    };
    try {
        spent = (await deps.spending?.(input.userId, input.account)) ?? null;
        const token = await deps.token(input.userId, input.account);
        if (!token) return emit({ kind: "error", code: "signed-out" });
        const ready = await deps.prepare();
        if (turn.cancelled) return emit({ kind: "finish", reason: "cancelled" });
        if (!ready) return emit({ kind: "error", code: "not-installed" });
        home = join(ready.home, randomUUID());
        await mkdir(home, { recursive: true });
        const env = turnEnv(token, home);
        if (!env) return emit({ kind: "error", code: "signed-out" });
        const options = {
            ...claudeChatOptions({
                claudePath: ready.claudePath,
                cwd: home,
                model: input.model,
                system: input.system,
                effort: input.effort,
                mcp: input.mcp,
                env
            }),
            abortController: turn.abort,
            canUseTool: (
                name: string,
                toolInput: Record<string, unknown>,
                context?: { toolUseID?: string }
            ): Promise<PermissionResult> =>
                new Promise((resolve) => {
                    if (turn.cancelled)
                        return resolve({ behavior: "deny", message: "The turn was canceled." });
                    const approvalId = randomUUID();
                    turn.approvals.set(approvalId, (allow) =>
                        resolve(
                            allow
                                ? { behavior: "allow", updatedInput: toolInput }
                                : {
                                      behavior: "deny",
                                      message: "The person declined this tool call."
                                  }
                        )
                    );
                    emit({
                        kind: "approval",
                        approvalId,
                        callId: (context?.toolUseID ?? approvalId).slice(0, 200),
                        name: name.slice(0, 200),
                        input: toolInput
                    });
                })
        };
        const state = { streamed: false };
        for await (const message of ready.sdk.query({
            prompt: chatPrompt(input.messages),
            options
        })) {
            const limit = message as { type?: unknown; rate_limit_info?: unknown };
            // What is left of the plan, as Claude Code saw it on this turn.
            if (limit.type === "rate_limit_event")
                void notePlanLimit(input.userId, input.account, limit.rate_limit_info);
            await noteRefusal(refusedBy(message as Parameters<typeof mapClaudeMessage>[0]));
            for (const event of mapClaudeMessage(
                message as Parameters<typeof mapClaudeMessage>[0],
                state
            ))
                emit(bounded(event));
        }
        emit(
            turn.cancelled
                ? { kind: "finish", reason: "cancelled" }
                : { kind: "finish", reason: "stop" }
        );
    } catch (error) {
        if (turn.cancelled) emit({ kind: "finish", reason: "cancelled" });
        else {
            // Claude Code's own words name paths and internals: logged, never shown.
            console.error(
                `[polar] server subscription turn ${turnId} failed:`,
                error instanceof Error ? error.message : "unknown"
            );
            await noteRefusal(isSignInRefusal(error instanceof Error ? error.message : null));
            emit({ kind: "error", code: claudeFailureCode(error) });
        }
    } finally {
        if (home) await rm(home, { recursive: true, force: true }).catch(() => undefined);
    }
}

/** Longest text one event may carry (`runnerChatEventSchema`). */
const TEXT_MAX = 64_000;

function bounded(event: ChatEvent): ChatEvent {
    if ((event.kind === "text" || event.kind === "reasoning") && event.text.length > TEXT_MAX)
        return { ...event, text: event.text.slice(0, TEXT_MAX) };
    return event;
}

/**
 * Run one turn on the server, or carry on one that stopped at an approval,
 * and yield its events in order: ending after `finish` or `error`, or after an
 * `approval`, which parks the turn for its answer. A turn that says nothing
 * for `TURN_IDLE_MS` ends in `error: failed`; an aborted one is canceled.
 */
export async function* runServerSubscriptionTurn(
    input: ServerTurnInput,
    deps?: ServerTurnDeps
): AsyncGenerator<core.RunnerChatEvent> {
    let turn: ServerTurn;
    if (input.resume) {
        const held = serverTurns.get(input.turnId);
        if (!held || held.userId !== input.userId) {
            yield { kind: "error", code: "failed" };
            return;
        }
        turn = held;
        if (turn.parked) clearTimeout(turn.parked);
        turn.parked = null;
        for (const answer of input.resume.answers) {
            const resolve = turn.approvals.get(answer.approvalId);
            turn.approvals.delete(answer.approvalId);
            resolve?.(answer.allow);
        }
    } else {
        turn = {
            userId: input.userId,
            abort: new AbortController(),
            approvals: new Map(),
            queue: [],
            wake: null,
            parked: null,
            cancelled: false,
            done: false
        };
        serverTurns.set(input.turnId, turn);
        void drive(input.turnId, turn, input, deps ?? (await defaultDeps()));
    }
    let parked = false;
    const onAbort = () => cancel(turn);
    input.signal?.addEventListener("abort", onAbort, { once: true });
    try {
        while (!input.signal?.aborted) {
            if (turn.queue.length === 0) {
                const idle = await new Promise<boolean>((resolve) => {
                    const timer = setTimeout(() => resolve(true), TURN_IDLE_MS);
                    turn.wake = () => {
                        clearTimeout(timer);
                        resolve(false);
                    };
                    input.signal?.addEventListener("abort", () => turn.wake?.(), { once: true });
                });
                turn.wake = null;
                if (idle) {
                    cancel(turn);
                    yield { kind: "error", code: "failed" };
                    return;
                }
                continue;
            }
            const event = turn.queue.shift()!;
            if (event.kind === "approval") {
                parked = true;
                park(input.turnId, turn);
            }
            yield event;
            if (event.kind === "finish" || event.kind === "error" || event.kind === "approval")
                return;
        }
    } finally {
        input.signal?.removeEventListener("abort", onAbort);
        if (!parked && serverTurns.get(input.turnId) === turn) {
            serverTurns.delete(input.turnId);
            if (!turn.done) cancel(turn);
        }
    }
}

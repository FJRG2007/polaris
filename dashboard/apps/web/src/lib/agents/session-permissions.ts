/**
 * Answering a Claude session's permission prompt from anywhere.
 *
 * Claude Code runs a `PermissionRequest` hook when it is about to ask for
 * permission, and the hook may answer for the person
 * (https://code.claude.com/docs/en/hooks#permissionrequest-decision-control).
 * Polaris's hook posts the request here and waits a bounded time. In that time
 * the request is shown on the session page and pushed to the owner's devices
 * with Allow / Deny buttons; whichever answer lands first is the decision. If
 * nobody answers in time the hook prints nothing and the agent's own prompt in
 * the terminal is the one that counts, exactly as before.
 *
 * An answer is a conditional write on a pending row, so pressing twice, or on
 * two devices, records one answer and reports it to both.
 */

import { z } from "zod";
import { prisma, type Prisma } from "@polaris/db";
import { normalizeHookEvent } from "./session-hooks";
import { touchSession, subscribeSession } from "./session-live";
import { hunkDiffSchema, keptHunksSchema, type HunkDiff } from "@/lib/polar/hunks";
import { askAnswerSchema, storedAsk, MAX_ANSWER_CHARS, type SessionAsk } from "./session-asks";

/** How long the hook waits for an answer. The hook's own curl and Claude's
 *  timeout for it are a little longer (see session-hooks), so the server is
 *  always the side that gives up first and answers "no decision". */
export const PERMISSION_WAIT_MS = 120_000;

export const PERMISSION_CHOICES = ["allow", "deny", "always"] as const;
export type PermissionChoice = (typeof PERMISSION_CHOICES)[number];

export type PermissionStatus = PermissionChoice | "pending" | "expired";

export const permissionAnswerSchema = z.object({
    requestId: z.string().trim().uuid(),
    choice: z.enum(PERMISSION_CHOICES),
    /** For a question or a plan: what was chosen or typed (session-asks). */
    answer: askAnswerSchema.optional(),
    /** For an edit offered hunk by hunk, allowed: the hunks kept. */
    hunks: keptHunksSchema.optional()
});

/** The hunks an answer kept, or null for an answer that named none. Pure. */
export function keptHunks(answer: unknown): number[] | null {
    const kept =
        answer && typeof answer === "object"
            ? (answer as { keptHunks?: unknown }).keptHunks
            : undefined;
    const parsed = keptHunksSchema.safeParse(kept);
    return parsed.success ? parsed.data : null;
}

/** The edit a stored request offers hunk by hunk, or null. Pure. */
export function storedHunks(raw: unknown): HunkDiff | null {
    const hunks = raw && typeof raw === "object" ? (raw as { hunks?: unknown }).hunks : undefined;
    const parsed = hunkDiffSchema.safeParse(hunks);
    return parsed.success ? parsed.data : null;
}

/** The most of a typed message a denial carries back to the agent: what a
 *  question's or a plan's feedback holds, so the same row reads for both. */
export const DENIAL_REASON_MAX = MAX_ANSWER_CHARS;

/**
 * What the agent is told when a request is denied: the person's own words when
 * the denial came from a message they sent instead (Claude Code's "No, and tell
 * Claude what to do differently"), else the plain refusal. Pure.
 */
export function denialMessage(answer: unknown): string {
    const given =
        answer && typeof answer === "object"
            ? (answer as { feedback?: unknown; byMessage?: unknown })
            : {};
    const reason = typeof given.feedback === "string" ? given.feedback.trim() : "";
    if (reason) return `The user declined this and said instead: ${reason}`;
    if (given.byMessage === true) return "The user declined this and sent a new message instead.";
    return "Denied from Polaris by the session owner.";
}

/** The kinds of event after which a prompt is no longer the one on screen. */
const SETTLING_KINDS = new Set([
    "prompt",
    "turn.end",
    "turn.failed",
    "session.end",
    "session.clear"
]);

export function settlesPermissions(kind: string): boolean {
    return SETTLING_KINDS.has(kind);
}

/** The most of the agent's suggestions worth keeping. */
const MAX_SUGGESTIONS_BYTES = 8 * 1024;

const suggestionSchema = z
    .object({ type: z.string().max(40), destination: z.string().max(40).optional() })
    .passthrough();

/**
 * What a PermissionRequest payload asks, or null when it is not one.
 * Pure: the payload is the agent's, and only what passes is kept.
 */
export function readPermissionRequest(
    payload: unknown
): { tool: string; detail: string; suggestions: Prisma.InputJsonValue | null } | null {
    const event = normalizeHookEvent(payload);
    if (!event || event.kind !== "permission") return null;
    const raw = (payload as Record<string, unknown>).permission_suggestions;
    let suggestions: Prisma.InputJsonValue | null = null;
    if (Array.isArray(raw)) {
        const kept = raw.filter((entry) => suggestionSchema.safeParse(entry).success);
        const text = JSON.stringify(kept);
        if (kept.length > 0 && text.length <= MAX_SUGGESTIONS_BYTES)
            suggestions = kept as Prisma.InputJsonValue;
    }
    return { tool: event.subject.slice(0, 80), detail: event.detail, suggestions };
}

/** Permission updates "always allow" may apply: rules and directories, for this
 *  session only. Never a mode change - that is a bigger grant than the prompt
 *  on screen, and bypass in particular is not Polaris's to switch on. */
const ALWAYS_TYPES = new Set(["addRules", "addDirectories"]);

/**
 * The hook's standard output for a status. Pure.
 *
 * `{}` for anything not answered: no decision, so the agent asks in its own
 * terminal. "always" replays the agent's own suggestions with the destination
 * forced to `session`, so nothing is written into the repository's settings;
 * with no usable suggestion it allows the whole tool for the session.
 */
export function hookDecision(
    status: PermissionStatus,
    tool: string,
    suggestions: unknown,
    answer: unknown = null,
    /** An allowed edit with only some of its hunks kept (`partialInput`):
     *  the input it runs with instead, and what the agent is told. */
    partial: { readonly input: Record<string, unknown>; readonly note: string } | null = null
): Record<string, unknown> {
    if (status === "pending" || status === "expired") return {};
    if (status === "allow" && partial) {
        return {
            hookSpecificOutput: {
                hookEventName: "PermissionRequest",
                decision: { behavior: "allow", updatedInput: partial.input, message: partial.note }
            }
        };
    }
    if (status === "deny") {
        return {
            hookSpecificOutput: {
                hookEventName: "PermissionRequest",
                decision: { behavior: "deny", message: denialMessage(answer) }
            }
        };
    }
    const decision: Record<string, unknown> = { behavior: "allow" };
    if (status === "always") {
        const offered = Array.isArray(suggestions) ? suggestions : [];
        const updates = offered
            .filter(
                (entry): entry is Record<string, unknown> =>
                    Boolean(entry) &&
                    typeof entry === "object" &&
                    ALWAYS_TYPES.has(String((entry as Record<string, unknown>).type))
            )
            .map((entry) => ({ ...entry, destination: "session" }));
        decision.updatedPermissions =
            updates.length > 0
                ? updates
                : [
                      {
                          type: "addRules",
                          rules: [{ toolName: tool }],
                          behavior: "allow",
                          destination: "session"
                      }
                  ];
    }
    return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision } };
}

/** Record a new prompt. Other pending ones stay open: an agent that runs tools
 *  in parallel asks for each at once, and expiring the earlier ones made each of
 *  those calls fall back and ask again. Each still ends on its own - answered,
 *  timed out in `awaitPermission`, or `expirePermissions` when the agent moves on. */
export async function openPermissionRequest(
    sessionId: string,
    request: {
        tool: string;
        detail: string;
        suggestions: Prisma.InputJsonValue | null;
        /** A question's or a plan's input, echoed back with the answer. */
        input?: Prisma.InputJsonValue | null;
        /** Whether a denial's reason reaches the agent in the turn it is on:
         *  a hook's deny message or a Polaris tool's result does, an ACP
         *  prompt's reject option does not. */
        carriesReason?: boolean;
    }
): Promise<string> {
    const row = await prisma.agentPermissionRequest.create({
        data: {
            sessionId,
            tool: request.tool || "tool",
            detail: request.detail,
            ...(request.suggestions !== null ? { suggestions: request.suggestions } : {}),
            ...(request.input ? { input: request.input } : {}),
            ...(request.carriesReason ? { carriesReason: true } : {})
        },
        select: { id: true }
    });
    touchSession(sessionId);
    return row.id;
}

/** Mark the session's pending prompts expired, because the agent moved on. */
export async function expirePermissions(sessionId: string): Promise<void> {
    const moved = await prisma.agentPermissionRequest.updateMany({
        where: { sessionId, status: "pending" },
        data: { status: "expired" }
    });
    if (moved.count > 0) touchSession(sessionId);
}

const POLL_MS = 1000;

/**
 * Wait for the request to be answered, up to `waitMs` or until `signal` aborts.
 * Woken at once by an answer in this process, and reads the row every second
 * for one written by another. A request still pending at the end is expired, so
 * the page stops offering buttons nobody is listening to.
 */
export async function awaitPermission(
    requestId: string,
    sessionId: string,
    waitMs: number = PERMISSION_WAIT_MS,
    signal?: AbortSignal
): Promise<{
    status: PermissionStatus;
    tool: string;
    suggestions: unknown;
    input?: unknown;
    answer?: unknown;
}> {
    const deadline = Date.now() + waitMs;
    let wake: (() => void) | null = null;
    const unsubscribe = subscribeSession(sessionId, () => wake?.());
    try {
        for (;;) {
            const row = await prisma.agentPermissionRequest.findUnique({
                where: { id: requestId },
                select: { status: true, tool: true, suggestions: true, input: true, answer: true }
            });
            if (!row) return { status: "expired", tool: "", suggestions: null };
            if (row.status !== "pending")
                return {
                    status: row.status as PermissionStatus,
                    tool: row.tool,
                    suggestions: row.suggestions,
                    input: row.input,
                    answer: row.answer
                };
            const left = deadline - Date.now();
            if (left <= 0 || signal?.aborted) {
                await prisma.agentPermissionRequest.updateMany({
                    where: { id: requestId, status: "pending" },
                    data: { status: "expired" }
                });
                touchSession(sessionId);
                return { status: "expired", tool: row.tool, suggestions: row.suggestions };
            }
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, Math.min(POLL_MS, left));
                wake = () => {
                    clearTimeout(timer);
                    resolve();
                };
                signal?.addEventListener("abort", () => wake?.(), { once: true });
            });
            wake = null;
        }
    } finally {
        unsubscribe();
    }
}

/** A pending prompt as the session page shows it. */
export interface PendingPermission {
    readonly id: string;
    readonly tool: string;
    readonly detail: string;
    readonly at: string;
    /** A question with options or a plan to approve, instead of a tool call. */
    readonly ask: SessionAsk | null;
    /** An edit that can be kept hunk by hunk: its two sides; null otherwise. */
    readonly hunks: HunkDiff | null;
}

export async function pendingPermission(sessionId: string): Promise<PendingPermission | null> {
    const row = await prisma.agentPermissionRequest.findFirst({
        where: { sessionId, status: "pending" },
        orderBy: { createdAt: "desc" },
        select: { id: true, tool: true, detail: true, createdAt: true, input: true }
    });
    return row
        ? {
              id: row.id,
              tool: row.tool,
              detail: row.detail,
              at: row.createdAt.toISOString(),
              ask: row.input ? storedAsk(row.tool, row.input) : null,
              hunks: row.input ? storedHunks(row.input) : null
          }
        : null;
}

export type AnswerOutcome =
    | { readonly ok: true; readonly status: PermissionChoice }
    | { readonly ok: false; readonly reason: "gone" | "expired" | "answered" };

/**
 * Record an answer from somebody who may control the session.
 *
 * `canControl` is the caller's check that this account may steer the session -
 * the same one prompting it uses - run against the request's own session, so a
 * request id from another session gets nowhere. Idempotent: the same answer
 * again is a success, a different one after it is reported as already answered.
 */
export async function answerPermission(
    requestId: string,
    choice: PermissionChoice,
    userId: string,
    canControl: (sessionId: string) => Promise<boolean>,
    answer: Prisma.InputJsonValue | null = null
): Promise<AnswerOutcome> {
    const row = await prisma.agentPermissionRequest.findUnique({
        where: { id: requestId },
        select: { sessionId: true, status: true }
    });
    if (!row || !(await canControl(row.sessionId))) return { ok: false, reason: "gone" };
    const moved = await prisma.agentPermissionRequest.updateMany({
        where: { id: requestId, status: "pending" },
        data: {
            status: choice,
            answeredById: userId,
            answeredAt: new Date(),
            ...(answer ? { answer } : {})
        }
    });
    if (moved.count > 0) {
        touchSession(row.sessionId);
        return { ok: true, status: choice };
    }
    const now = await prisma.agentPermissionRequest.findUnique({
        where: { id: requestId },
        select: { status: true }
    });
    if (now?.status === choice) return { ok: true, status: choice };
    return { ok: false, reason: now?.status === "expired" ? "expired" : "answered" };
}

/**
 * Deny every request still open on a session because its owner sent a message
 * instead. The message reaches the agent once: as the reason, where the
 * request carries one back into the turn the agent is on (`carriesReason`) and
 * the message has no files a reason cannot hold, else as a new message the
 * caller sends - the denial then says only that one is coming. `carried` is
 * how many took the message as their reason; when it is above 0 the caller
 * sends nothing more. Conditional on `pending`, so an answer that landed first
 * stands.
 */
export async function denyPendingFor(
    sessionId: string,
    userId: string,
    reason: string,
    options: { withFiles?: boolean } = {}
): Promise<{ denied: number; carried: number }> {
    const feedback = options.withFiles ? "" : reason.trim().slice(0, DENIAL_REASON_MAX);
    const answered = { status: "deny", answeredById: userId, answeredAt: new Date() };
    const [carried, plain] = await prisma.$transaction([
        prisma.agentPermissionRequest.updateMany({
            where: { sessionId, status: "pending", carriesReason: true },
            data: { ...answered, answer: feedback ? { feedback } : { byMessage: true } }
        }),
        prisma.agentPermissionRequest.updateMany({
            where: { sessionId, status: "pending" },
            data: { ...answered, answer: { byMessage: true } }
        })
    ]);
    const denied = carried.count + plain.count;
    if (denied > 0) touchSession(sessionId);
    return { denied, carried: feedback ? carried.count : 0 };
}

/**
 * The person's hooks in Polar Chat. Chat has no sandbox, so only the handlers
 * that run no code here do: an http hook is a POST through the vetted fetch
 * (public addresses only, every hop checked), a prompt hook a question to the
 * chat's own model. A command hook is skipped in Chat and runs in Code
 * sessions, where there is a sandbox to run it in.
 *
 * The events Chat has: UserPromptSubmit (block the message, or add context),
 * PreToolUse (deny, ask, allow, or change the input) and PostToolUse
 * (feedback beside the result).
 *
 * Server-only.
 */

import * as runner from "@/lib/polar/user-hooks/runner";
import * as outcome from "@/lib/polar/user-hooks/outcome";
import { hookSourcesFor } from "@/lib/polar/user-hooks/store";
import type { HookEvent } from "@/lib/polar/user-hooks/schema";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";
import { prisma } from "@polaris/db";
import { generateText, type LanguageModel, type ToolSet } from "ai";

export interface ChatHooks {
    run(event: HookEvent, input: Record<string, unknown>, signal: AbortSignal): Promise<outcome.HookOutcome>;
}

/** Chat's executors: http through the vetted fetch, prompt on `model`. */
export function chatExecutors(model: LanguageModel | null, request = configuredRequest): runner.HookExecutors {
    return {
        async http(handler, body, timeoutMs, signal) {
            const response = await request(
                handler.url,
                {
                    method: "POST",
                    headers: { ...(handler.headers ?? {}), "content-type": "application/json" },
                    body,
                    signal,
                    timeoutMs
                },
                { allowPrivate: false }
            );
            const bytes = await readCapped(response as never, runner.STREAM_BYTES_MOST);
            return { status: response.status, body: bytes ? new TextDecoder().decode(bytes) : "" };
        },
        ...(model
            ? {
                  async prompt(text: string, _model: string | undefined, _timeoutMs: number, signal: AbortSignal) {
                      const result = await generateText({
                          model,
                          system: runner.PROMPT_HOOK_SYSTEM,
                          prompt: text,
                          maxRetries: 0,
                          abortSignal: signal
                      });
                      return result.text;
                  }
              }
            : {})
    };
}

/** The hooks of one chat (the account's, and its project's when it is filed
 *  under one), or null when the person has none that apply. */
export async function chatHooks(userId: string, threadId: string, model: LanguageModel | null): Promise<ChatHooks | null> {
    const thread = await prisma.polarThread.findFirst({ where: { id: threadId, userId }, select: { projectId: true } });
    const sources = await hookSourcesFor(userId, { projectId: thread?.projectId ?? null });
    if (sources.length === 0) return null;
    const executors = chatExecutors(model);
    return {
        async run(event, input, signal) {
            const payload: runner.HookInput = {
                session_id: threadId,
                transcript_path: "",
                cwd: "",
                permission_mode: "default",
                ...input,
                hook_event_name: event
            };
            return (await runner.runHooks(sources, event, payload, executors, signal)).outcome;
        }
    };
}

/**
 * The turn's tools with PreToolUse and PostToolUse around each call: a denial
 * is answered as the tool's refusal, a changed input is what runs, and what
 * the hooks said after is put beside the result.
 */
export function withChatHooks<T extends ToolSet>(tools: T, hooks: ChatHooks | null): T {
    if (!hooks) return tools;
    const out: ToolSet = {};
    for (const [name, entry] of Object.entries(tools)) {
        const run = entry.execute;
        if (!run) {
            out[name] = entry;
            continue;
        }
        out[name] = {
            ...entry,
            execute: async (input: unknown, options: { toolCallId?: string; abortSignal?: AbortSignal }) => {
                const signal = options.abortSignal ?? new AbortController().signal;
                const base = { tool_name: name, tool_input: input, tool_use_id: options.toolCallId ?? "" };
                const before = await hooks.run("PreToolUse", base, signal);
                if (before.decision === "deny" || before.blocked !== null) {
                    return { ok: false, text: before.decisionReason || before.blocked || "A hook refused this call." };
                }
                const given = before.updatedInput ?? input;
                const result: unknown = await run(given as never, options as never);
                const after = await hooks.run("PostToolUse", { ...base, tool_input: given, tool_response: result }, signal);
                if (after.ran === 0 || (!after.blocked && after.context.length === 0)) return result;
                const hookFeedback = outcome.postToolText("", { ...after, updatedToolOutput: "" }).trim();
                // Beside the result's own fields, so a card that reads them still does.
                return result && typeof result === "object" && !Array.isArray(result)
                    ? { ...(result as Record<string, unknown>), hookFeedback }
                    : { result, hookFeedback };
            }
        } as ToolSet[string];
    }
    return out as T;
}

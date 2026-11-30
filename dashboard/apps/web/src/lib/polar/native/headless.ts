/**
 * `polaris-agent -p --output-format json|stream-json`: one turn printed the
 * way `claude -p` prints it, so a script or CI step written for Claude Code
 * reads the native engine the same way.
 *
 * `stream-json` is one object per line: `system`/`init` first, then each
 * assistant line of the transcript (text and `tool_use` blocks, the real tool
 * input) and each tool-result line (`tool_result` blocks), then the `result`.
 * The prompt itself is not echoed, as Claude Code does not echo it. `json` is
 * the `result` alone. Both are read off the transcript the engine already
 * writes (`transcript.ts`, Claude Code's own record shape), so there is no
 * second account of the turn to drift from the first.
 *
 * Fields the engine does not know - cost, the API's own timings - are left out
 * rather than filled with a guess.
 *
 * Sources: https://code.claude.com/docs/en/headless (formats, `result`,
 * `session_id`), https://code.claude.com/docs/en/agent-sdk/typescript
 * (`SDKSystemMessage` init, `SDKAssistantMessage`, `SDKUserMessage`,
 * `SDKResultMessage` subtypes).
 */

import { randomUUID } from "node:crypto";
import type { TranscriptRecord } from "@/lib/polar/native/transcript";

/** `--output-format`, as `claude -p` takes it. */
export const OUTPUT_FORMATS = ["text", "json", "stream-json"] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

export interface InitFacts {
    readonly sessionId: string;
    readonly cwd: string;
    readonly model: string;
    readonly tools: readonly string[];
    readonly mcpServers: readonly string[];
    readonly permissionMode: string;
}

/** The first line: which conversation this is and what it runs with. */
export function initMessage(facts: InitFacts): Record<string, unknown> {
    return {
        type: "system",
        subtype: "init",
        uuid: randomUUID(),
        session_id: facts.sessionId,
        cwd: facts.cwd,
        tools: [...facts.tools],
        // Listed only once they connected (`connectMcpServers`).
        mcp_servers: facts.mcpServers.map((name) => ({ name, status: "connected" })),
        model: facts.model,
        permissionMode: facts.permissionMode
    };
}

/**
 * The message one transcript line stands for, or null for a line that is not
 * one: the prompt, an interruption, a compaction, a subagent's sidechain.
 */
export function transcriptMessage(line: string, sessionId: string): Record<string, unknown> | null {
    let record: TranscriptRecord;
    try {
        record = JSON.parse(line) as TranscriptRecord;
    } catch {
        return null;
    }
    if (record.isSidechain || record.isCompactSummary || !record.message) return null;
    if (record.type === "assistant") {
        return { type: "assistant", uuid: record.uuid, session_id: sessionId, parent_tool_use_id: null, message: record.message };
    }
    if (record.type === "user" && record.message.content.length > 0 && record.message.content.every((block) => block.type === "tool_result")) {
        return { type: "user", uuid: record.uuid, session_id: sessionId, parent_tool_use_id: null, message: record.message };
    }
    return null;
}

/** How the turn went, as `main.ts` knows it. */
export interface TurnFacts {
    readonly sessionId: string;
    readonly durationMs: number;
    /** The turn's answer; absent when it threw. */
    readonly turn?: { readonly text: string; readonly interrupted: boolean; readonly stepLimit: boolean; readonly steps: number };
    /** Why it failed, when it threw. */
    readonly error?: string;
}

/** The last line, and the whole output of `--output-format json`. */
export function resultMessage(facts: TurnFacts): Record<string, unknown> {
    const { turn } = facts;
    const subtype = !turn || turn.interrupted ? "error_during_execution" : turn.stepLimit ? "error_max_turns" : "success";
    const isError = subtype !== "success";
    const errors = !turn
        ? [facts.error ?? "The turn failed."]
        : turn.interrupted
          ? ["Interrupted."]
          : turn.stepLimit
            ? [`Stopped after ${turn.steps} steps.`]
            : [];
    return {
        type: "result",
        subtype,
        uuid: randomUUID(),
        session_id: facts.sessionId,
        is_error: isError,
        duration_ms: Math.max(0, Math.round(facts.durationMs)),
        num_turns: turn?.steps ?? 0,
        ...(turn ? { result: turn.text } : {}),
        ...(isError ? { errors } : {})
    };
}

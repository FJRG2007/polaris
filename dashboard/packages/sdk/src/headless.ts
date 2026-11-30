/**
 * A session's turn in the message shape of Claude Code's headless mode and
 * Agent SDK, so a script written against `claude -p --output-format
 * stream-json` or the SDK's `query()` reads a Polaris run the same way.
 *
 * The envelope is theirs: one object per line with a `type`, a `system/init`
 * first, `assistant` and `user` messages whose `message.content` holds `text`,
 * `tool_use` and `tool_result` blocks, and a `result` last, with the final
 * answer in `result` and the session in `session_id`. The fields are the ones
 * Polaris has: a session keeps a summary of a tool call's input rather than
 * the input itself, so `tool_use.input` is `{ summary }`, and a session does
 * not price its own tokens, so there is no `total_cost_usd`.
 *
 * Sources: https://code.claude.com/docs/en/headless (output formats, `result`
 * and `session_id`), https://code.claude.com/docs/en/agent-sdk/typescript
 * (`query()`, `SDKMessage`, `SDKResultMessage` subtypes).
 */

import type * as schemas from "./schemas.js";

export interface HeadlessTextBlock {
    readonly type: "text";
    readonly text: string;
}
export interface HeadlessToolUseBlock {
    readonly type: "tool_use";
    readonly id: string;
    readonly name: string;
    readonly input: { readonly summary: string };
}
export interface HeadlessToolResultBlock {
    readonly type: "tool_result";
    readonly tool_use_id: string;
    readonly content: string;
    readonly is_error?: true;
}

/** The first message: which session this is and what runs it. */
export interface HeadlessInitMessage {
    readonly type: "system";
    readonly subtype: "init";
    readonly uuid: string;
    readonly session_id: string;
    /** The coding agent the session runs. */
    readonly agent: string;
    /** "owner/name", or empty for a workspace. */
    readonly repo: string;
    readonly branch: string;
    /** The model asked for, as "provider/model"; null for the agent's default. */
    readonly model: string | null;
}

export interface HeadlessAssistantMessage {
    readonly type: "assistant";
    readonly uuid: string;
    readonly session_id: string;
    readonly parent_tool_use_id: null;
    readonly message: {
        readonly role: "assistant";
        readonly content: readonly (HeadlessTextBlock | HeadlessToolUseBlock)[];
    };
}

export interface HeadlessUserMessage {
    readonly type: "user";
    readonly uuid: string;
    readonly session_id: string;
    readonly parent_tool_use_id: null;
    readonly message: { readonly role: "user"; readonly content: readonly HeadlessToolResultBlock[] };
}

/** How the turn ended. `waiting` is Polaris's own: the agent asked somebody something. */
export type TurnOutcome = "done" | "failed" | "waiting" | "ended";

/** The last message. A script finds it by `type`, as Claude Code's docs say to. */
export interface HeadlessResultMessage {
    readonly type: "result";
    readonly subtype: "success" | "error_during_execution";
    readonly uuid: string;
    readonly session_id: string;
    readonly is_error: boolean;
    /** The agent's last answer in the turn. */
    readonly result: string;
    readonly duration_ms: number;
    /** Assistant messages in the turn. */
    readonly num_turns: number;
    /** What went wrong, on an error. */
    readonly errors?: readonly string[];
    /** True when the agent stopped to ask somebody something; prompt the
     *  session again (`resume`) with the answer. */
    readonly waiting: boolean;
    /** The session's state when the turn ended. */
    readonly state: schemas.SessionState;
}

export type HeadlessMessage =
    | HeadlessInitMessage
    | HeadlessAssistantMessage
    | HeadlessUserMessage
    | HeadlessResultMessage;

/** How a frame ends the turn, or null to keep following. */
export function turnOutcome(frame: schemas.StreamFrame): TurnOutcome | null {
    if (frame.type === "event" && frame.data.kind === "turn.end") return "done";
    if (frame.type === "event" && frame.data.kind === "turn.failed") return "failed";
    if (frame.type === "session" && frame.data.state === "waiting") return "waiting";
    if (frame.type === "end") return "ended";
    return null;
}

function newId(): string {
    return globalThis.crypto.randomUUID();
}

/**
 * Turns the frames of one turn into headless messages, in order, and gives
 * the result at its end. One per turn: a resumed session's next prompt gets a
 * new one.
 */
export class HeadlessTurn {
    private initialized = false;
    private assistants = 0;
    private lastText = "";
    private session: schemas.Session | null = null;
    private readonly started: number;

    constructor(
        private readonly sessionId: string,
        private readonly options: { readonly model?: string; readonly now?: () => number } = {}
    ) {
        this.started = (options.now ?? Date.now)();
    }

    /** The messages one frame stands for: none, or one. */
    push(frame: schemas.StreamFrame): HeadlessMessage[] {
        const out: HeadlessMessage[] = [];
        if (frame.type === "session") this.session = frame.data;
        if (!this.initialized && frame.type === "session") {
            this.initialized = true;
            out.push({
                type: "system",
                subtype: "init",
                uuid: newId(),
                session_id: this.sessionId,
                agent: frame.data.agent,
                repo: frame.data.repo,
                branch: frame.data.branch,
                model: this.options.model || null
            });
        }
        if (frame.type !== "message" || frame.data.role !== "agent") return out;
        const { data } = frame;
        if (data.kind === "text" || data.kind === "tool") {
            this.assistants++;
            if (data.kind === "text") this.lastText = data.body;
            out.push({
                type: "assistant",
                uuid: data.id,
                session_id: this.sessionId,
                parent_tool_use_id: null,
                message: {
                    role: "assistant",
                    content: [
                        data.kind === "text"
                            ? { type: "text", text: data.body }
                            : { type: "tool_use", id: data.ref || data.id, name: data.subject, input: { summary: data.body } }
                    ]
                }
            });
        } else if (data.kind === "result") {
            out.push({
                type: "user",
                uuid: data.id,
                session_id: this.sessionId,
                parent_tool_use_id: null,
                message: {
                    role: "user",
                    content: [
                        {
                            type: "tool_result",
                            tool_use_id: data.ref,
                            content: data.body,
                            ...(data.subject === "error" ? { is_error: true as const } : {})
                        }
                    ]
                }
            });
        }
        return out;
    }

    /** The closing message for an outcome; `error` is a reason of the caller's own. */
    result(outcome: TurnOutcome, error?: string): HeadlessResultMessage {
        const failed = outcome === "failed" || outcome === "ended" || Boolean(error);
        const reason =
            error ??
            this.session?.error ??
            (outcome === "ended" ? "The session ended before the turn finished." : "The turn failed.");
        return {
            type: "result",
            subtype: failed ? "error_during_execution" : "success",
            uuid: newId(),
            session_id: this.sessionId,
            is_error: failed,
            result: this.lastText,
            duration_ms: Math.max(0, (this.options.now ?? Date.now)() - this.started),
            num_turns: this.assistants,
            ...(failed ? { errors: [reason] } : {}),
            waiting: outcome === "waiting",
            state: this.session?.state ?? "working"
        };
    }
}

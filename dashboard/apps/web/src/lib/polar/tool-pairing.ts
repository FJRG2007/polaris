/**
 * Every tool call a prompt sends answered by its result, right after it.
 *
 * OpenAI's chat API and everything that speaks it (OpenRouter, Groq, Mistral,
 * ...) refuse a history where an assistant message's `tool_calls` are not each
 * followed by a `tool` message with the same id - OpenRouter's "Tool results
 * are missing for tool calls ...". A stored conversation gets one whenever a
 * turn stopped between the call and its result: the reader pressed stop, the
 * process restarted mid-tool, a step failed after the model asked for a tool.
 * Once one is stored, every later turn of that chat is refused the same way by
 * every provider, so Polar never answers there again.
 *
 * The repair is the one the established agents make: a call with no result is
 * answered by a synthetic error result saying it was interrupted - OpenCode's
 * `MessageV2.toModelMessages` sends "[Tool execution was interrupted]" for a
 * pending or running tool part (packages/opencode/src/session/message-v2.ts),
 * Claude Code sends a `tool_result` "[Request interrupted by user for tool
 * use]" - so the model knows the call happened and did not return. A result
 * whose call is gone is dropped, a provider-executed call (a provider's own
 * web search) with no result is dropped, since no other provider can answer
 * for it, and a result found elsewhere in the prompt is moved back beside its
 * call. The AI SDK itself refuses such a history before any provider is asked
 * (`MissingToolResultsError`, "Tool results are missing for tool calls ..."),
 * so it runs on the messages a turn hands `streamText` (`api/polar/chat`) and
 * again on every call the router makes (`router/chain.ts`): a chat stored
 * broken answers again on its next turn with nothing rewritten.
 *
 * One call with no result is not broken: the one the person just approved or
 * denied, answered in the prompt's last message. `streamText` runs it (or
 * writes its denial) before asking the model, and only while it has no result
 * (`collectToolApprovals`), so a synthetic one here means it never runs.
 *
 * Pure.
 */

/** The shape both an SDK `ModelMessage[]` and a provider call's prompt share:
 *  the repair runs on either. */
interface Part {
    type: string;
    toolCallId?: string;
    toolName?: string;
    providerExecuted?: boolean;
    approvalId?: string;
}
interface Message {
    role: string;
    content: string | Part[];
}
interface ResultPart extends Part {
    type: "tool-result";
    toolCallId: string;
}

const partsOf = (message: Message): Part[] => (typeof message.content === "string" ? [] : message.content);

/** What the model is told a call with no result came to. */
export const INTERRUPTED_RESULT = "[Tool execution was interrupted before it returned a result]";

/** The calls the SDK still has to settle: an approval answered in the last
 *  message, with no result yet. */
function awaitingRun(prompt: readonly Message[]): ReadonlySet<string> {
    const waiting = new Set<string>();
    const last = prompt.at(-1);
    if (last?.role !== "tool") return waiting;
    const answers = new Set(
        partsOf(last).flatMap((part) => (part.type === "tool-approval-response" ? [part.approvalId] : []))
    );
    const parts = prompt.flatMap(partsOf);
    for (const part of parts) {
        if (part.type === "tool-approval-request" && part.toolCallId && answers.has(part.approvalId)) {
            waiting.add(part.toolCallId);
        }
    }
    for (const part of parts) {
        if (part.type === "tool-result" && part.toolCallId) waiting.delete(part.toolCallId);
    }
    return waiting;
}

/** The prompt with every client-run tool call followed by its result, except one
 *  still waiting to run. Returns the same array when nothing needed repair. */
export function withPairedToolCalls<M extends Message>(prompt: M[]): M[] {
    const waiting = awaitingRun(prompt);
    if (paired(prompt, waiting)) return prompt;
    // Every client-run result, by call id, wherever it sits.
    const results = new Map<string, ResultPart>();
    for (const message of prompt) {
        if (message.role !== "tool") continue;
        for (const part of partsOf(message)) {
            if (part.type === "tool-result" && part.toolCallId && !results.has(part.toolCallId)) {
                results.set(part.toolCallId, part as ResultPart);
            }
        }
    }
    const placed = new Set<string>();
    const out: Message[] = [];
    for (const message of prompt) {
        if (message.role === "tool") {
            // Results are re-placed beside their calls; approval answers stay.
            const kept = partsOf(message).filter((part) => part.type !== "tool-result");
            if (kept.length > 0) out.push({ ...message, content: kept });
            continue;
        }
        if (message.role !== "assistant" || typeof message.content === "string") {
            out.push(message);
            continue;
        }
        const ownResults = new Set(
            message.content.flatMap((part) => (part.type === "tool-result" ? [part.toolCallId] : []))
        );
        const content = message.content.filter(
            (part) =>
                part.type !== "tool-call" ||
                part.providerExecuted !== true ||
                ownResults.has(part.toolCallId)
        );
        if (content.length === 0) continue;
        out.push({ ...message, content });
        const answers: ResultPart[] = [];
        for (const part of content) {
            if (part.type !== "tool-call" || !part.toolCallId) continue;
            if (part.providerExecuted === true || placed.has(part.toolCallId)) continue;
            placed.add(part.toolCallId);
            if (waiting.has(part.toolCallId)) continue;
            answers.push(
                results.get(part.toolCallId) ?? ({
                    type: "tool-result",
                    toolCallId: part.toolCallId,
                    toolName: part.toolName ?? "",
                    output: { type: "error-text", value: INTERRUPTED_RESULT }
                } as ResultPart)
            );
        }
        if (answers.length > 0) out.push({ role: "tool", content: answers });
    }
    return mergeToolRuns(out) as M[];
}

/** Consecutive tool messages as one, as the SDK itself sends them. */
function mergeToolRuns(messages: Message[]): Message[] {
    const out: Message[] = [];
    for (const message of messages) {
        const last = out.at(-1);
        if (message.role === "tool" && last?.role === "tool") {
            out[out.length - 1] = { ...last, content: [...partsOf(last), ...partsOf(message)] };
        } else {
            out.push(message);
        }
    }
    return out;
}

/** Whether every client-run call is answered in the tool messages right after
 *  it, bar those `waiting` to run, and every result answers a call just before
 *  it. */
function paired(prompt: readonly Message[], waiting: ReadonlySet<string>): boolean {
    for (let index = 0; index < prompt.length; index++) {
        const message = prompt[index]!;
        if (message.role === "tool") {
            if (partsOf(message).some((part) => part.type === "tool-result")) return false;
            continue;
        }
        if (message.role !== "assistant" || typeof message.content === "string") continue;
        const ownResults = new Set(
            message.content.flatMap((part) => (part.type === "tool-result" ? [part.toolCallId] : []))
        );
        const calls: string[] = [];
        for (const part of message.content) {
            if (part.type !== "tool-call" || !part.toolCallId) continue;
            if (part.providerExecuted === true) {
                if (!ownResults.has(part.toolCallId)) return false;
            } else if (!waiting.has(part.toolCallId)) {
                calls.push(part.toolCallId);
            }
        }
        const answered = new Set<string>();
        let next = index + 1;
        for (; next < prompt.length && prompt[next]!.role === "tool"; next++) {
            for (const part of partsOf(prompt[next]!)) {
                if (part.type !== "tool-result" || !part.toolCallId) continue;
                if (!calls.includes(part.toolCallId) || answered.has(part.toolCallId)) return false;
                answered.add(part.toolCallId);
            }
        }
        if (answered.size !== calls.length) return false;
        index = next - 1;
    }
    return true;
}

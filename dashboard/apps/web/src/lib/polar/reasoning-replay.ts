/**
 * What of a model's earlier reasoning goes back to a model.
 *
 * From an earlier turn, only what is marked with who wrote it: the router sends
 * it back to that same provider, model and key where one takes it, and drops it
 * for anybody else (`router/history-fit.ts`). The rest goes: a provider that
 * does not take reasoning back
 * refuses the whole call for it (OpenRouter's upstreams answer 400 "property
 * 'reasoning_content' is unsupported") and DeepSeek documents a 400 for its own
 * `reasoning_content` sent back. The answer the turn is still writing - a tool call waiting on its
 * approval - keeps its own, which Anthropic's signed thinking needs to carry
 * on; the router strips it again if another model continues
 * (`router/chain.ts`).
 *
 * Pure and isomorphic.
 */

import type { UIMessage } from "ai";
import { ORIGIN_KEY } from "@/lib/polar/router/origin-key";

/** Reasoning the router can place: it carries who wrote it. */
const marked = (part: object): boolean =>
    Boolean((part as { providerMetadata?: Record<string, unknown> }).providerMetadata?.[ORIGIN_KEY]);

/** The conversation without the unmarked reasoning of any answer before the last
 *  message the person sent. An answer left with nothing but its step markers
 *  keeps them: it is the answer, not a failure. */
export function withoutEarlierReasoning<T extends UIMessage>(messages: readonly T[]): T[] {
    let lastUser = -1;
    for (let index = messages.length - 1; index >= 0; index--) {
        if (messages[index]!.role === "user") {
            lastUser = index;
            break;
        }
    }
    return messages.map((message, index) =>
        index < lastUser &&
        message.role === "assistant" &&
        message.parts.some((part) => part.type === "reasoning" && !marked(part))
            ? { ...message, parts: message.parts.filter((part) => part.type !== "reasoning" || marked(part)) }
            : message
    );
}

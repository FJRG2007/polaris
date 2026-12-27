/**
 * Earlier turns' tool results, cut down before they are sent again.
 *
 * The answer that followed already says what mattered in them, and a record
 * read two turns ago may have changed since. The turn in progress - everything
 * after the person's newest message - is left whole. Anthropic's context
 * editing (tool result clearing) does the same.
 *
 * Pure.
 */

import type { ModelMessage } from "ai";

/** Most characters of one earlier result the model reads again. */
export const EARLIER_RESULT_MAX = 1_500;

const NOTE = "\n[cut: an earlier result. Call the tool again if you need the rest.]";

function cut(text: string): string {
    return text.length > EARLIER_RESULT_MAX ? `${text.slice(0, EARLIER_RESULT_MAX)}${NOTE}` : text;
}

/** The smaller form of one result's output, or the output when it is small.
 *  An object keeps its short fields (`ok`, a tab's `site`): the gate reads them. */
function smaller(output: { type: string; value?: unknown }): { type: string; value?: unknown } {
    const { type, value } = output;
    if (typeof value === "string") return { type, value: cut(value) };
    const json = JSON.stringify(value ?? null);
    if (json.length <= EARLIER_RESULT_MAX) return output;
    const record = value as { data?: unknown; text?: unknown } | null;
    if (record && typeof record === "object" && typeof record.text === "string") {
        const { data: _data, ...rest } = record;
        return { type, value: { ...rest, text: cut(record.text) } };
    }
    return { type: "text", value: cut(json) };
}

export function trimEarlierResults<T extends ModelMessage>(messages: readonly T[]): T[] {
    const turn = messages.map((message) => message.role).lastIndexOf("user");
    return messages.map((message, index) => {
        if (index >= turn || !Array.isArray(message.content)) return message;
        const content = (message.content as unknown as { type: string; output?: never }[]).map((part) =>
            part.type === "tool-result" && part.output
                ? { ...part, output: smaller(part.output) }
                : part
        );
        return { ...message, content } as unknown as T;
    });
}

/**
 * The newest message marked as a cache breakpoint: Anthropic then reuses the
 * conversation so far on the next step instead of billing it whole again.
 * The mark moves rather than piles up - a step's messages carry into the next
 * one, and a request takes four breakpoints at most. Other providers ignore
 * the key.
 */
export function withCachedHistory<T extends ModelMessage>(messages: readonly T[]): T[] {
    return messages.map((message, index) => {
        const last = index === messages.length - 1;
        if (!last && !message.providerOptions?.anthropic?.cacheControl) return message;
        const { cacheControl: _moved, ...anthropic } = message.providerOptions?.anthropic ?? {};
        return {
            ...message,
            providerOptions: {
                ...message.providerOptions,
                anthropic: last
                    ? { ...anthropic, cacheControl: { type: "ephemeral" } }
                    : anthropic
            }
        };
    });
}

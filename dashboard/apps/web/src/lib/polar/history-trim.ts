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

/** A fence tag the cut left half-written at the end of the text. */
const HALF_TAG = /<\/?(?:untrusted_[^>]*|[a-z_]{0,10})$/i;

/** The closing tags of the `<untrusted_...>` fences a cut text leaves open, so
 *  what follows is never read as part of what a page said. */
function closeFences(text: string): string {
    const open: string[] = [];
    for (const [, slash, name] of text.matchAll(/<(\/?)(untrusted_\w+)[^>]*>/gi)) {
        if (!slash) open.push(name!);
        else if (open.includes(name!)) open.splice(open.lastIndexOf(name!), 1);
    }
    return open
        .reverse()
        .map((name) => `\n</${name}>`)
        .join("");
}

/** A cut is made once: its own result, note and closed fences included, is
 *  read back as it is, so every later turn sends the same bytes. */
function cut(text: string): string {
    const done = text.endsWith(NOTE) && text.length <= EARLIER_RESULT_MAX + NOTE.length + 200;
    if (done || text.length <= EARLIER_RESULT_MAX) return text;
    const kept = text.slice(0, EARLIER_RESULT_MAX).replace(HALF_TAG, "");
    return `${kept}${closeFences(kept)}${NOTE}`;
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
        const content = (message.content as unknown as { type: string; output?: never }[]).map(
            (part) =>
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
                anthropic: last ? { ...anthropic, cacheControl: { type: "ephemeral" } } : anthropic
            }
        };
    });
}

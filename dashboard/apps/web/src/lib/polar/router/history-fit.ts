/**
 * A conversation fitted to the provider about to read it, so the model can be
 * changed at any message.
 *
 * Two things one provider writes into a history are refused by another:
 *
 * - A tool call's id. Mistral takes exactly nine letters and digits
 *   ("Tool call id ... must be a-z, A-Z, 0-9, with a length of 9"); Anthropic
 *   takes `^[a-zA-Z0-9_-]+$` and OpenAI at most 40 characters, while other
 *   models write ids such as `functions.bash:0` or long hex runs.
 * - An OpenAI Responses item id on an earlier answer. The client sends it as a
 *   reference to an item that provider stored, which another provider, another
 *   key or a call made with `store: false` never did ("Item with id ... not
 *   found"). The answer's text and calls are still there, and are sent whole.
 *
 * Pure.
 */

import { createHash } from "node:crypto";

const MISTRAL = /mistral|codestral|devstral|magistral|ministral|pixtral/i;
const MISTRAL_ID = /^[a-zA-Z0-9]{9}$/;
const PLAIN_ID = /^[a-zA-Z0-9_-]{1,40}$/;

interface Part {
    type: string;
    toolCallId?: string;
    providerOptions?: Record<string, Record<string, unknown> | undefined>;
}

/** Whether this step's provider is Mistral's own API, which pins the id's form.
 *  A Mistral model behind an aggregator takes the aggregator's ids. */
function strictIds(provider: string, model: string): boolean {
    if (provider === "mistral") return true;
    return (provider === "google-vertex" || provider === "azure") && MISTRAL.test(model);
}

/** `id` as the target takes it: unchanged when it already fits, else a stable
 *  stand-in, the same for the call and its result. */
export function fittedCallId(id: string, strict: boolean): string {
    if ((strict ? MISTRAL_ID : PLAIN_ID).test(id)) return id;
    const digest = createHash("sha256").update(id).digest("hex");
    return strict ? digest.slice(0, 9) : `call_${digest.slice(0, 24)}`;
}

/** A part without the item id an OpenAI Responses answer carries. */
function withoutItemId(part: Part): Part {
    const options = part.providerOptions;
    const held = ["openai", "azure"].filter((name) => options?.[name]?.itemId !== undefined);
    if (!options || held.length === 0) return part;
    const next = { ...options };
    for (const name of held) {
        const { itemId: _dropped, ...rest } = next[name]!;
        next[name] = rest;
    }
    return { ...part, providerOptions: next };
}

/** The prompt as `provider`'s `model` reads it; the same array when nothing in
 *  it needed changing. */
export function fitHistory<T extends readonly { role: string; content: unknown }[]>(
    prompt: T,
    provider: string,
    model: string
): T {
    const strict = strictIds(provider, model);
    let lastUser = -1;
    for (let index = prompt.length - 1; index >= 0; index--) {
        if (prompt[index]!.role === "user") {
            lastUser = index;
            break;
        }
    }
    let changed = false;
    const fitted = prompt.map((message, index) => {
        if (!Array.isArray(message.content)) return message;
        let edited = false;
        const content = (message.content as Part[]).map((part) => {
            let next = index < lastUser ? withoutItemId(part) : part;
            if (typeof next.toolCallId === "string") {
                const id = fittedCallId(next.toolCallId, strict);
                if (id !== next.toolCallId) next = { ...next, toolCallId: id };
            }
            if (next !== part) edited = true;
            return next;
        });
        if (!edited) return message;
        changed = true;
        return { ...message, content };
    });
    return (changed ? fitted : prompt) as T;
}

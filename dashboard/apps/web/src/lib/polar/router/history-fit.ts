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
 *   reference to an item that provider stored, which another provider or
 *   another key never did ("Item with id ... not found"). The answer's text and
 *   calls are still there, and are sent whole.
 *
 * What the same provider, model family and key wrote goes back exactly as it
 * went the turn before, reasoning and item ids included: the provider's prompt
 * cache matches a request's prefix byte for byte, and stripping it would also
 * throw the reasoning away. Each answer's parts carry who wrote them
 * (`stampOrigin`); a part without that mark is taken for somebody else's.
 *
 * Pure.
 */

import { createHash } from "node:crypto";
import { ORIGIN_KEY } from "@/lib/polar/router/origin-key";

const MISTRAL = /mistral|codestral|devstral|magistral|ministral|pixtral/i;
const MISTRAL_ID = /^[a-zA-Z0-9]{9}$/;
const PLAIN_ID = /^[a-zA-Z0-9_-]{1,40}$/;

export { ORIGIN_KEY };

/** OpenAI keeps a response's items for 30 days; one day short of that, a
 *  reference is no longer trusted. */
const ITEM_KEPT_MS = 29 * 24 * 60 * 60 * 1000;

/** Who wrote a part: provider, model family and key, and when. */
export interface Origin {
    from: string;
    at: number;
}

/** A model's family: its id without the date or `latest` of one release. */
export function modelFamily(model: string): string {
    return model.replace(/(?:[-@](?:\d{8}|\d{4}-\d{2}-\d{2}|latest))+(?=$|-v\d)/i, "");
}

/** The mark one step's answer carries. The key is hashed: the mark reaches the
 *  person's browser with the answer. */
export function originOf(provider: string, model: string, keyId: string | undefined, at = Date.now()): Origin {
    const key = createHash("sha256").update(keyId ?? "").digest("hex").slice(0, 12);
    return { from: `${provider}/${modelFamily(model)}/${key}`, at };
}

/** Whether `provider`'s `model` takes the reasoning of an earlier turn back.
 *  The others refuse it (OpenRouter's upstreams) or never read it. */
function replaysReasoning(provider: string, model: string): boolean {
    if (provider === "anthropic" || provider === "openai" || provider === "azure") return true;
    // DeepSeek and Moonshot require their own reasoning back with tools, and
    // Z.AI asks for it unchanged (`quality/provider-request.ts` fills the rest).
    if (provider === "google-ai" || provider === "deepseek" || provider === "moonshot" || provider === "zai") return true;
    // A ChatGPT plan answers with its reasoning encrypted, to be sent back.
    if (provider.startsWith("chatgpt-plan")) return true;
    return (provider === "amazon-bedrock" || provider === "google-vertex") && /claude|anthropic|gemini/i.test(model);
}

interface Part {
    type: string;
    toolCallId?: string;
    providerOptions?: Record<string, Record<string, unknown> | undefined>;
}

/** Whether a part is marked as written by this origin, recently enough for the
 *  provider to still hold it; null for a part that carries no mark. */
function wroteIt(part: Part, origin: Origin): boolean | null {
    const mark = part.providerOptions?.[ORIGIN_KEY];
    if (!mark) return null;
    return mark.from === origin.from && typeof mark.at === "number" && origin.at - mark.at < ITEM_KEPT_MS;
}

type Marked = { type: string; providerMetadata?: unknown };

/** A part of an answer with its writer on it. A delta is marked only when it
 *  carries metadata of its own, which would otherwise replace the mark. */
export function stamped<T extends Marked>(part: T, origin: Origin): T {
    const carries =
        /^(text|reasoning)(-start|-end)?$|^tool-call$/.test(part.type) ||
        (/^(text|reasoning)-delta$/.test(part.type) && part.providerMetadata !== undefined);
    if (!carries) return part;
    const metadata = (part.providerMetadata ?? {}) as Record<string, unknown>;
    return { ...part, providerMetadata: { ...metadata, [ORIGIN_KEY]: { from: origin.from, at: origin.at } } };
}

/** An answer's stream with each part marked as `origin`'s. */
export function stampOrigin<T extends Marked>(stream: ReadableStream<T>, origin: Origin): ReadableStream<T> {
    return stream.pipeThrough(
        new TransformStream<T, T>({
            transform(part, controller) {
                controller.enqueue(stamped(part, origin));
            }
        })
    );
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

/**
 * The prompt as `provider`'s `model`, on key `keyId`, reads it; the same array
 * when nothing in it needed changing. `ownReasoning` false drops the unmarked
 * reasoning of the turn in progress: another step wrote it.
 */
export function fitHistory<T extends readonly { role: string; content: unknown }[]>(
    prompt: T,
    provider: string,
    model: string,
    { keyId, ownReasoning = true, at }: { keyId?: string; ownReasoning?: boolean; at?: number } = {}
): T {
    const strict = strictIds(provider, model);
    const origin = originOf(provider, model, keyId, at);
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
        const earlier = index < lastUser;
        let edited = false;
        const content: Part[] = [];
        for (const part of message.content as Part[]) {
            const own = wroteIt(part, origin);
            // An item id goes back from an earlier turn only when this origin
            // wrote it; in the turn in progress, unless another one did.
            const foreign = earlier ? own !== true : own === false;
            // Unmarked reasoning is what a caller of the API chose to send back;
            // it goes to the step the call was made for.
            const reasoning = part.type === "reasoning" && message.role === "assistant";
            if (
                reasoning &&
                (own === false ||
                    (own === null && !ownReasoning) ||
                    (own === true && earlier && !replaysReasoning(provider, model)))
            ) {
                edited = true;
                continue;
            }
            let next = foreign ? withoutItemId(part) : part;
            if (typeof next.toolCallId === "string") {
                const id = fittedCallId(next.toolCallId, strict);
                if (id !== next.toolCallId) next = { ...next, toolCallId: id };
            }
            if (next !== part) edited = true;
            content.push(next);
        }
        if (!edited) return message;
        changed = true;
        return { ...message, content };
    });
    return (changed ? fitted : prompt) as T;
}

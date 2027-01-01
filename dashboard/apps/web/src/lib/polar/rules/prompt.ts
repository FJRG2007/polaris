/**
 * The rules over what is about to be sent: every piece of text in the call,
 * with its history. Pure apart from what it is handed.
 *
 * What is new since the model last answered can be blocked, asked about or
 * routed. Of several messages a person sent with no answer between, only the
 * last is new. Older turns are never a reason to refuse the call, so one
 * refused message does not end a conversation: what a rule would refuse there
 * is redacted instead, and never sent.
 */

import type { StepBudget } from "@/lib/polar/rules/regex";
import type { Phase, Rule } from "@/lib/polar/rules/schema";
import type { LanguageModelV4Prompt } from "@ai-sdk/provider";
import { decide, Redactor, type Decision, type Facts } from "@/lib/polar/rules/engine";

export interface CallFacts {
    provider: string;
    model: string;
    cost: number | null;
    size: number;
    now: Date;
    /** What checking the whole request may spend, its answer included. */
    budget: StepBudget;
}

export interface PromptOutcome {
    prompt: LanguageModelV4Prompt;
    block: Rule | null;
    ask: { rule: Rule; text: string } | null;
    route: Rule | null;
    decisions: Array<{ phase: Phase; decision: Decision }>;
}

/** What stands for something that is not sent and has no part to redact. */
export const WITHHELD = "[withheld]";

interface Segment {
    text: string;
    phases: Phase[];
    fresh: boolean;
    /** A person's message that got no answer and has another one after it. */
    unanswered?: boolean;
    /** A file's name and type, which stand for the whole file. */
    header?: boolean;
    toolName?: string;
    args?: unknown;
}

type Read = (segment: Omit<Segment, "fresh" | "unanswered">) => string;

/** Walks the call's text, replacing each piece with what `visit` returns. */
export function mapPrompt(
    prompt: LanguageModelV4Prompt,
    visit: (segment: Segment) => string
): LanguageModelV4Prompt {
    let answered = -1;
    let asked = -1;
    prompt.forEach((message, index) => {
        if (message.role === "assistant") answered = index;
        if (message.role === "user") asked = index;
    });
    return prompt.map((message, index) => {
        if (message.role === "system") {
            return {
                ...message,
                content: visit({ text: message.content, phases: ["prompt"], fresh: false })
            };
        }
        const unanswered = message.role === "user" && index > answered && index < asked;
        const fresh = index > answered && !unanswered;
        const read: Read = (segment) => visit({ ...segment, fresh, unanswered });
        const content = (message.content as unknown as Array<Record<string, unknown>>).map(
            (part) => {
                if (part.type === "text" || part.type === "reasoning") {
                    const phases: Phase[] =
                        message.role === "assistant" ? ["prompt", "answer"] : ["prompt"];
                    const text = read({ text: part.text as string, phases });
                    return text === part.text ? part : { ...part, text };
                }
                if (part.type === "tool-call") {
                    const input = mapStrings(part.input, (text) =>
                        read({
                            text,
                            phases: ["prompt", "tool_call"],
                            toolName: part.toolName as string,
                            args: part.input
                        })
                    );
                    return { ...part, input };
                }
                if (part.type === "tool-result") {
                    const output = part.output as {
                        type: string;
                        value?: unknown;
                        reason?: string;
                    };
                    const toolName = part.toolName as string;
                    const map = (text: string) => read({ text, phases: ["tool_result"], toolName });
                    if (output.value !== undefined) {
                        return {
                            ...part,
                            output: { ...output, value: mapStrings(output.value, map) }
                        };
                    }
                    return output.reason
                        ? { ...part, output: { ...output, reason: map(output.reason) } }
                        : part;
                }
                if (part.type === "file") return mapFile(part, read);
                return part;
            }
        );
        return { ...message, content };
    }) as LanguageModelV4Prompt;
}

const DEPTH_MOST = 12;

/** Every string inside a value, as JSON holds it. Keys and file bytes stay. */
export function mapStrings(value: unknown, map: (text: string) => string, depth = 0): unknown {
    if (typeof value === "string") return map(value);
    if (!value || typeof value !== "object") return value;
    if (depth > DEPTH_MOST) return mapDeep(value, map);
    if (Array.isArray(value)) return value.map((item) => mapStrings(item, map, depth + 1));
    if ("toJSON" in value && typeof value.toJSON === "function") {
        const plain: unknown = value.toJSON();
        const mapped = mapStrings(plain, map, depth + 1);
        return mapped === plain ? value : mapped;
    }
    const mediaType = fileTypeOf(value as Record<string, unknown>);
    return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
            key,
            key === "data" && mediaType !== null && holdsBytes(item)
                ? mapFileData(item, mediaType, map)
                : mapStrings(item, map, depth + 1)
        ])
    );
}

/** A value nested too deep to walk, read as its JSON text. */
function mapDeep(value: object, map: (text: string) => string): unknown {
    let json: string;
    try {
        json = JSON.stringify(value) ?? "null";
    } catch {
        return WITHHELD;
    }
    // Escapes would split what a rule looks for.
    const text = json.replace(
        /\\(?:u[0-9a-f]{4}|.)/g,
        (escaped) => JSON.parse(`"${escaped}"`) as string
    );
    const mapped = map(text);
    if (mapped === text) return value;
    if (text !== json) return mapped;
    try {
        return JSON.parse(mapped);
    } catch {
        return mapped;
    }
}

const FILE_PART = /^(file|image|media)(-|$)/;
const BASE64 = /^(data:[^,]{0,200};base64,)?[A-Za-z0-9+/_\r\n-]*={0,2}\s?$/;
const TEXTUAL = /^text(\/|$)|[/+](json|xml|yaml|csv|x-sh|javascript|typescript|sql)\b/i;

/** The media type of a file, image or media part; null for anything else. */
function fileTypeOf(part: Record<string, unknown>): string | null {
    if (typeof part.type !== "string" || !FILE_PART.test(part.type)) return null;
    const mediaType = part.mediaType ?? part.mimeType;
    return typeof mediaType === "string" ? mediaType : null;
}

type Bytes = Uint8Array | string;
type FileData = Bytes | { type: "data"; data: Bytes };

function isBytes(data: unknown): data is Bytes {
    return typeof data === "string" ? BASE64.test(data) : data instanceof Uint8Array;
}

function holdsBytes(data: unknown): data is FileData {
    if (isBytes(data)) return true;
    const tagged = data as { type?: unknown; data?: unknown } | null;
    return typeof tagged === "object" && tagged?.type === "data" && isBytes(tagged.data);
}

/** File bytes: read when they are text, left as they are when not. */
function mapFileData(data: FileData, mediaType: string, map: (text: string) => string): FileData {
    if (!TEXTUAL.test(mediaType)) return data;
    if (typeof data === "string" || data instanceof Uint8Array) return mapTextBytes(data, map);
    return { ...data, data: mapTextBytes(data.data, map) };
}

function mapTextBytes(data: Bytes, map: (text: string) => string): Bytes {
    const body = typeof data === "string" ? data.indexOf(",") + 1 : 0;
    const source =
        typeof data === "string" ? Buffer.from(data.slice(body), "base64") : Buffer.from(data);
    const before = source.toString("utf8");
    const after = map(before);
    if (after === before) return data;
    const bytes = Buffer.from(after, "utf8");
    return typeof data === "string" ? data.slice(0, body) + bytes.toString("base64") : bytes;
}

/** A file is read as its name, type and, when it is text, its content. */
function mapFile(part: Record<string, unknown>, read: Read): Record<string, unknown> {
    const data = part.data as { type: string; data?: Bytes; text?: string; url?: URL };
    const mediaType = String(part.mediaType ?? "");
    const name = read({
        text: `${String(part.filename ?? "")}\n${mediaType}`,
        phases: ["file"],
        header: true
    });
    const map = (text: string) => read({ text, phases: ["file", "prompt"] });
    let checked = part;
    if (data.type === "text") {
        const text = map(data.text ?? "");
        if (text !== data.text) checked = { ...part, data: { ...data, text } };
    } else if (data.type === "data" && TEXTUAL.test(mediaType)) {
        const before = data.data ?? "";
        const after = mapTextBytes(before, map);
        if (after !== before) checked = { ...part, data: { ...data, data: after } };
    }
    return name === WITHHELD ? { type: "text", text: WITHHELD } : checked;
}

const stops = (rule: Rule): boolean =>
    rule.definition.action === "block" || rule.definition.action === "ask";

/** History cannot be refused, only withheld. */
function withheld(rules: readonly Rule[]): Rule[] {
    return rules.map((rule) =>
        stops(rule)
            ? {
                  ...rule,
                  definition: { ...rule.definition, action: "redact" as const, restore: true }
              }
            : rule
    );
}

export function promptSize(prompt: LanguageModelV4Prompt): number {
    let size = 0;
    mapPrompt(prompt, (segment) => {
        size += segment.text.length;
        return segment.text;
    });
    return size;
}

export async function checkPrompt(
    rules: readonly Rule[],
    prompt: LanguageModelV4Prompt,
    call: CallFacts,
    redactor: Redactor,
    /** Whether the person already approved this rule for this text. */
    approved: (rule: Rule, text: string) => boolean = () => false
): Promise<PromptOutcome> {
    const outcome: Omit<PromptOutcome, "prompt"> = {
        block: null,
        ask: null,
        route: null,
        decisions: []
    };
    const older = withheld(rules);
    const stopping = new Set(rules.filter(stops).map((rule) => rule.id));
    let judged = false;
    const run = (segment: Segment): string => {
        const list = segment.fresh ? rules : older;
        const { text } = segment;
        const hits: Decision["redactions"] = [];
        let refused = false;
        for (const phase of segment.phases) {
            const facts: Facts = {
                ...call,
                phase,
                text,
                toolName: segment.toolName,
                args: segment.args
            };
            const decision = decide(list, facts);
            hits.push(...decision.redactions);
            outcome.route ??= decision.route;
            // Refused before it was ever answered, with no part of it to redact.
            refused ||=
                Boolean(segment.unanswered) &&
                decision.matched.some(
                    ({ rule, watching }) =>
                        !watching &&
                        stopping.has(rule.id) &&
                        (segment.header ||
                            !decision.redactions.some((hit) => hit.rule.id === rule.id)) &&
                        !approved(rule, text)
                );
            if (!segment.fresh) continue;
            judged = true;
            outcome.block ??= decision.block;
            if (decision.ask && !approved(decision.ask, text))
                outcome.ask ??= { rule: decision.ask, text };
            if (decision.matched.length) outcome.decisions.push({ phase, decision });
        }
        return refused ? WITHHELD : redactor.apply(text, hits);
    };
    const segments: Segment[] = [];
    mapPrompt(prompt, (segment) => {
        segments.push(segment);
        return segment.text;
    });
    const checked: string[] = [];
    for (const segment of segments) {
        await call.budget.breathe();
        checked.push(run(segment));
    }
    let at = 0;
    const mapped = mapPrompt(prompt, () => checked[at++]!);
    // Rules about the call itself (size, cost, hour) are judged even when
    // nothing new carries text.
    if (!judged) run({ text: "", phases: ["prompt"], fresh: true });
    return { ...outcome, prompt: mapped };
}

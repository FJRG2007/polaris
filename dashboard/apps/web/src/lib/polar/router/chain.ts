/**
 * The router itself: an AI SDK middleware that walks an ordered list of steps
 * - one model on one key each - until one answers.
 *
 * Modeled on free-claude-code's candidate loop (`application/execution.py`)
 * and its admission controller (`providers/admission.py`), with three things it
 * does not do:
 *
 * - **Keys rotate.** A step is a model on a key, and the plan holds every key
 *   of a provider in its owner's order, so a refused, rate-limited or spent key
 *   hands the call to the next key of the same provider before any other model
 *   is asked. free-claude-code only ever uses the key number written on the
 *   fallback entry.
 * - **A refusal is remembered for what it is about** (`health.ts`): the next
 *   turn starts on a key that works instead of re-learning the refusal.
 * - **Waiting is the last resort, not the first.** When another step fits, the
 *   call moves on at once; only the last one standing is retried, with
 *   exponential backoff and the provider's own `Retry-After`, bounded so a chat
 *   never hangs for minutes.
 *
 * A stream is held back until its first piece of content, so a provider that
 * accepts the call and then fails before saying anything is routed past like
 * one that refused it (free-claude-code buffers the first 0.75 s for the same
 * reason). Once content has reached the reader a failure is carried on rather
 * than ended (`continuation.ts`): the next step that fits is shown what was
 * already written and asked to continue it, the way free-claude-code does.
 *
 * Once a step has answered, it answers every later step of the same turn, so
 * one model is billed for the whole turn and its tool calls stay coherent. A
 * short refusal halfway through is waited out on that same step
 * (`STANDING_WAIT_MS`): another model would be sent the whole conversation
 * again at full price, with none of it in its cache.
 *
 * Every step asked is reported with how it went and how long it took
 * (`onOutcome`), which is what the routing's live scores and success rates
 * are built from (`stats.ts`, `outcomes.ts`); and a step that is not the model
 * the conversation was on is told it is taking over (`handoff`, `sticky.ts`).
 *
 * Server-only.
 */

import type { LanguageModelMiddleware } from "ai";
import type { KeyLimits } from "@/lib/agents/key-limits";
import type { LanguageModelV4 } from "@/lib/polar/credit";
import { ruleStopOf } from "@/lib/polar/rules/errors";
import { admit, type Admission } from "@/lib/polar/router/limits";
import { readsSentFiles, sendsProviderTool, type StandInTarget } from "@/lib/polar/credit";
import {
    classifyProviderFailure,
    refusalLogLine,
    usageLimitOf,
    type FailureKind,
    type ProviderFailure
} from "@/lib/polar/provider-failure";
import { isContextOverflow } from "@/lib/polar/native/model-wire";
import { isPlanProvider } from "@/lib/polar/chatgpt-plan/accounts";
import { OUT_OF_CREDITS_REASON } from "@/lib/agents/out-of-credits";
import {
    coolingOf,
    limitedUntil,
    noteAnswered,
    noteRefusal,
    retryAfterMs
} from "@/lib/polar/router/health";
import { fitHistory } from "@/lib/polar/router/history-fit";
import { reasoningForRoute, type RouteReasoning, type SdkReasoning } from "@/lib/polar/routing";
import { effortCallOptions, mergeProviderOptions } from "@/lib/polar/effort";
import { withPairedToolCalls } from "@/lib/polar/tool-pairing";
import {
    MAX_CONTINUATIONS,
    continuable,
    continuationParams,
    withoutOverlap,
    type Delivered
} from "@/lib/polar/router/continuation";

type CallParams = Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0]["params"];
type StreamResult = Awaited<ReturnType<LanguageModelV4["doStream"]>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer P> ? P : never;

/** One model on one key, as the router tries it. */
export interface RouteStep extends StandInTarget {
    /** The provider's own model id. */
    modelId: string;
    /** The stored key it spends; absent for a credential with no row. */
    keyId?: string;
    limits?: KeyLimits;
    coolingUntil?: Date | null;
    coolingReason?: string | null;
    /** The effort this step runs at (`routing.ts`). */
    routeReasoning: RouteReasoning;
    /** Set on a key that has spent its own allowance: it refuses at once. */
    spent?: boolean;
    /** The model's context window in tokens; 0 or absent when unknown. A step
     *  whose window cannot hold the call - its messages and its tool list - is
     *  passed over rather than sent a turn it would truncate. */
    contextTokens?: number;
    /** Set on a stand-in for a model the person picked by hand: it is asked
     *  only when every earlier step of the call was refused for one of these
     *  reasons (a rate limit, an overload), never for a refused key or an empty
     *  account. The picked model is retried first, after the wait its provider
     *  asked for, because nothing else may answer for it until then. */
    onlyAfter?: ReadonlySet<FailureKind>;
}

/** The refusals that say a model is busy rather than wrong for the person: what a
 *  model picked by hand may be handed on after, once it has been retried. */
export const TRANSIENT_KINDS: ReadonlySet<FailureKind> = new Set(["rate", "busy"]);

/** The refusals the router moves past. A malformed request, a refusal of the
 *  content and a dropped connection are the call's, not the model's: another
 *  model would be asked the same thing and fail the same way. */
const ROUTABLE: ReadonlySet<FailureKind> = new Set([
    "key",
    "credit",
    "paid",
    "rate",
    "busy",
    "down",
    "model"
]);

/**
 * Whether a failure is one the router moves past. Besides the refusals above,
 * a failure with no HTTP status that names nothing - a stream that broke or
 * ended with no answer (`EmptyAnswer`), an error object nobody documents - is
 * the model's, not the call's: a 4xx with a status stays the call's. Pure.
 */
export function routes(failure: { kind: FailureKind; status: number | null }): boolean {
    return ROUTABLE.has(failure.kind) || (failure.kind === "other" && failure.status === null);
}

/** Whether a refusal is one the router moves past. Pure. */
export function isRoutable(error: unknown): boolean {
    return routes(classifyProviderFailure(error));
}

/** A stream that ended with no text and no tool call: nothing reached the
 *  reader, so it is routed past like a refusal rather than shown as an empty
 *  answer. Reasoning alone is not an answer. */
export class EmptyAnswer extends Error {
    constructor() {
        super("the model answered nothing");
        this.name = "EmptyAnswer";
    }
}

/** The refusals that stay true for the rest of the turn: a key refused, an
 *  account that cannot pay, a model the key cannot have. A later call of the
 *  same turn - the round after a tool call - is not sent to them again: it
 *  would only answer the same refusal, listed once more under a failed turn. */
const SETTLED: ReadonlySet<FailureKind> = new Set(["key", "credit", "paid", "model"]);

/** The refusals worth asking the same step again after a wait. */
const RETRYABLE: ReadonlySet<FailureKind> = new Set(["rate", "busy", "down"]);

/** How the last step standing is retried. */
export const RETRY = {
    /** Attempts after the first. */
    times: 3,
    baseMs: 1_000,
    /** Longest single wait, and longest a provider's `Retry-After` is honored
     *  for here: a longer one moves on rather than holding a chat open. */
    mostMs: 20_000,
    /** Longest the retries of one call may wait in all. */
    totalMs: 30_000
} as const;

/** Longest wait before the step answering a turn is asked once more after a
 *  short refusal, while another step could take over. */
export const STANDING_WAIT_MS = 5_000;

/** Longest wait for a slot on a key held to its own calls a minute: its window
 *  is a minute long, so one opens within it. */
const SLOT_WAIT_MS = 61_000;

/** The wait before retry `attempt` (1-based): doubling from `baseMs` with
 *  jitter, never under what the provider asked. Pure apart from the jitter. */
export function backoffMs(
    attempt: number,
    retryAfter: number | null,
    random = Math.random
): number {
    const doubling = Math.min(RETRY.baseMs * 2 ** (attempt - 1), RETRY.mostMs);
    return Math.max(doubling + random() * 500, retryAfter ?? 0);
}

/** What one step did, timed from the moment it was asked: `ok` once its
 *  answer ended (with the time to its first piece), else the refusal. */
export interface StepTiming {
    kind: FailureKind | "ok";
    latencyMs: number | null;
    ttftMs: number | null;
}

/** The model a conversation was on before this turn, for the handoff note. */
export interface HandoffFrom {
    provider: string;
    model: string;
}

/** What the router tells its caller. */
export interface RouteHooks {
    /** Runs once per step asked, with what it did (`StepTiming`). */
    onOutcome?: (index: number, timing: StepTiming) => void;
    /** The model that answered this conversation's last turn, when another
     *  step is to be told it is taking over (`sticky.ts`); null for none. */
    handoff?: () => HandoffFrom | null;
    /** The note a step that takes over is given. */
    handoffNote?: (from: HandoffFrom) => string;
    /** Runs when step `index` answers, with the refusal that moved the call
     *  off the first step, if one did. */
    onAnswered?: (index: number, firstRefusal: FailureKind | null) => void;
    /** Runs with each refusal, before the next step is tried. */
    onRefused?: (kind: FailureKind, index: number) => void;
    /** Waits; replaced in tests. */
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    /** Polar chose the first step, not the person: it too is passed over when
     *  its window cannot hold the call. A model picked by hand is always asked. */
    firstYields?: boolean;
}

/** Rough characters per token, to check a window holds a call. */
const CHARS_PER_TOKEN = 4;

/**
 * The tokens a call needs before its answer, roughly: the text of every
 * message, tool call and tool result, and the tool list as the provider is
 * sent it. A file's bytes are left out - providers count those their own way.
 * Pure.
 */
export function callTokens(params: Pick<CallParams, "prompt" | "tools">): number {
    let chars = 0;
    for (const message of params.prompt ?? []) {
        if (typeof message.content === "string") {
            chars += message.content.length;
            continue;
        }
        for (const part of message.content) {
            if (part.type === "text" || part.type === "reasoning") chars += part.text.length;
            else if (part.type === "tool-call") chars += JSON.stringify(part.input ?? "").length;
            else if (part.type === "tool-result") chars += JSON.stringify(part.output ?? "").length;
        }
    }
    for (const entry of params.tools ?? []) chars += JSON.stringify(entry).length;
    return Math.ceil(chars / CHARS_PER_TOKEN);
}

/** Whether a step's window holds a call of `tokens`; unknown holds anything. Pure. */
export function holdsCall(step: Pick<RouteStep, "contextTokens">, tokens: number): boolean {
    return !step.contextTokens || step.contextTokens > tokens;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener(
            "abort",
            () => {
                clearTimeout(timer);
                reject(signal.reason);
            },
            { once: true }
        );
    });
}

/** The parts a stream may send before it has said anything. */
const PREAMBLE: ReadonlySet<string> = new Set([
    "stream-start",
    "response-metadata",
    "raw",
    "text-start",
    "text-end",
    // Reasoning is held with the rest: a model that thinks and then says
    // nothing has not answered, and is routed past (`EmptyAnswer`).
    "reasoning-start",
    "reasoning-delta",
    "reasoning-end"
]);

/** Whether a part that is not preamble says nothing either: an empty text
 *  delta, or the end of a stream that said nothing before it. */
function saysNothing(part: { type: string; delta?: unknown }): boolean {
    return part.type === "text-delta" && !part.delta;
}

/** A stream's error part as the error it carries. */
class StreamRefusal extends Error {
    constructor(readonly error: unknown) {
        super("the provider failed before it answered");
        this.name = "StreamRefusal";
        this.cause = error;
    }
}

/** Carries on a stream that failed after content, or answers null to let the
 *  failure through. */
export type Resume = (error: unknown, delivered: Delivered) => Promise<StreamResult | null>;

/**
 * Read a stream up to its first piece of content. An error before it throws,
 * so the router can move on; otherwise the stream is handed back whole, the
 * parts already read first. `release` runs once the stream ends however it
 * ends. An error after content is offered to `resume`, which may hand back a
 * stream that continues the answer; the reader sees one answer either way.
 */
export async function heldStream(
    result: StreamResult,
    release: () => void,
    resume?: Resume
): Promise<StreamResult> {
    let reader = result.stream.getReader();
    const held: StreamPart[] = [];
    const delivered: Delivered = { text: "", tools: false };
    const openText = new Set<string>();
    const openReasoning = new Set<string>();
    const note = (part: StreamPart & { type: string }) => {
        const piece = part as { id?: string; delta?: string };
        if (part.type === "text-delta") delivered.text += piece.delta ?? "";
        else if (part.type === "text-start" && piece.id) openText.add(piece.id);
        else if (part.type === "text-end" && piece.id) openText.delete(piece.id);
        else if (part.type === "reasoning-start" && piece.id) openReasoning.add(piece.id);
        else if (part.type === "reasoning-end" && piece.id) openReasoning.delete(piece.id);
        else if (part.type.startsWith("tool-")) delivered.tools = true;
    };
    try {
        let said = false;
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            const part = value as StreamPart & { type: string; error?: unknown };
            if (part.type === "error") throw new StreamRefusal(part.error);
            // The end before anything was said: no text, no tool call.
            if (part.type === "finish") break;
            held.push(value);
            note(part);
            if (!PREAMBLE.has(part.type) && !saysNothing(part)) {
                said = true;
                break;
            }
        }
        if (!said) throw new EmptyAnswer();
    } catch (error) {
        reader.cancel().catch(() => undefined);
        release();
        throw error instanceof StreamRefusal ? error.error : error;
    }
    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        release();
    };
    let continued = 0;
    /** Whether the answer goes on in another stream; false ends it on the error. */
    const carryOn = async (
        error: unknown,
        controller: ReadableStreamDefaultController<StreamPart>
    ): Promise<boolean> => {
        // Once handed on, the stream that continues owns any further break
        // (and its own bound), so this one never carries on twice.
        if (!resume || delivered.tools || continued > 0) return false;
        // This stream's key is done with either way.
        finish();
        const next = await resume(error, { ...delivered }).catch(() => null);
        if (!next) return false;
        continued++;
        // The blocks the broken stream left open are closed as they stood.
        for (const id of openText) controller.enqueue({ type: "text-end", id } as StreamPart);
        for (const id of openReasoning)
            controller.enqueue({ type: "reasoning-end", id } as StreamPart);
        openText.clear();
        openReasoning.clear();
        reader = withoutOverlap(next.stream, delivered.text).getReader();
        return true;
    };
    const stream = new ReadableStream<StreamPart>({
        start(controller) {
            for (const part of held) controller.enqueue(part);
        },
        async pull(controller) {
            for (;;) {
                let failure: unknown;
                let failedPart: StreamPart | null = null;
                try {
                    const { value, done } = await reader.read();
                    if (done) {
                        finish();
                        controller.close();
                        return;
                    }
                    const part = value as StreamPart & { type: string; error?: unknown };
                    if (part.type !== "error") {
                        note(part);
                        controller.enqueue(value);
                        return;
                    }
                    failure = part.error;
                    failedPart = value;
                } catch (error) {
                    failure = error;
                }
                if (await carryOn(failure, controller)) continue;
                // Not carried on: the failure reaches the reader as it came, a
                // part as a part and a broken read as an error.
                if (failedPart) {
                    controller.enqueue(failedPart);
                    return;
                }
                finish();
                controller.error(failure);
                return;
            }
        },
        cancel(reason) {
            finish();
            return reader.cancel(reason);
        }
    });
    return { ...result, stream };
}

/** The call's tools without the provider-executed ones, and a tool choice
 *  that named one of them back to automatic. Pure. */
export function withoutProviderTools(
    params: Pick<CallParams, "tools" | "toolChoice">
): Pick<CallParams, "tools" | "toolChoice"> {
    if (!sendsProviderTool(params)) return { tools: params.tools, toolChoice: params.toolChoice };
    const tools = (params.tools ?? []).filter((entry) => entry.type !== "provider");
    const choice = params.toolChoice;
    const named = choice?.type === "tool" && !tools.some((entry) => entry.name === choice.toolName);
    return {
        tools: tools.length > 0 ? tools : undefined,
        toolChoice:
            named || (choice?.type === "required" && tools.length === 0) ? undefined : choice
    };
}

/**
 * The prompt without any reasoning part. A model's reasoning is its own: sent
 * to another model it is at best ignored and at worst refused (OpenRouter's
 * upstreams answer 400 "property 'reasoning_content' is unsupported"), and an
 * Anthropic signature is only valid where it was made. Pure.
 */
export function withoutReasoning(prompt: CallParams["prompt"]): CallParams["prompt"] {
    if (!prompt.some((message) => message.role === "assistant" && hasReasoning(message.content))) {
        return prompt;
    }
    return prompt.map((message) =>
        message.role === "assistant" && hasReasoning(message.content)
            ? { ...message, content: message.content.filter((part) => part.type !== "reasoning") }
            : message
    );
}

function hasReasoning(content: unknown): boolean {
    return (
        Array.isArray(content) &&
        content.some((part: { type?: string }) => part.type === "reasoning")
    );
}

/** The call as one step receives it: its effort, the answer length and
 *  reasoning another provider accepts, and the turn's earlier reasoning only
 *  when `ownReasoning` - this step wrote it and may need it back (Anthropic's
 *  signed thinking, DeepSeek within a tool loop). */
function adjust(
    step: RouteStep,
    params: CallParams,
    origin: string,
    ownReasoning = true,
    handoff: string | null = null
): CallParams {
    const current = params.reasoning as SdkReasoning | undefined;
    const neutral = step.reasoning ? reasoningForRoute(step.routeReasoning, current) : undefined;
    // The step's own provider parameter for that level (`effort.ts`), clamped
    // to a level this model offers.
    const effort = effortCallOptions(
        { provider: step.provider, model: step.modelId, reasoning: step.reasoning },
        neutral
    );
    // Tool call ids and stored item ids another model wrote (`history-fit.ts`).
    const prompt = fitHistory(
        ownReasoning ? params.prompt : withoutReasoning(params.prompt),
        step.provider,
        step.modelId
    );
    let next: CallParams = {
        ...params,
        prompt: handoff ? withHandoff(prompt, handoff) : prompt,
        reasoning: effort.reasoning,
        providerOptions: mergeProviderOptions(
            params.providerOptions,
            effort.providerOptions as never
        )
    };
    if (step.provider !== origin) {
        // A provider's own tool (its web search) runs only there: another
        // provider is sent every other tool, unchanged, and answers without it.
        next = {
            ...next,
            maxOutputTokens: stepOutputTokens(params.maxOutputTokens, step.outputTokens),
            ...withoutProviderTools(params)
        };
    }
    return next;
}

/**
 * The prompt with a handoff note for a model taking over a conversation: a
 * system message after the leading ones, where every provider accepts one.
 * Only for a conversation that has an answer to take over from. Pure.
 */
export function withHandoff(prompt: CallParams["prompt"], note: string): CallParams["prompt"] {
    if (!prompt.some((message) => message.role === "assistant")) return prompt;
    let at = 0;
    while (at < prompt.length && prompt[at]!.role === "system") at++;
    return [...prompt.slice(0, at), { role: "system", content: note }, ...prompt.slice(at)];
}

/**
 * The answer length another provider's step is asked for: the step's own
 * ceiling, never above the caller's. A caller's cap is the most it wants back
 * (a chat mention asks for a short reply) - replacing it with the step's
 * larger default asks an account low on credit to reserve far more than the
 * turn needs, and OpenRouter refuses that with a 402. Pure.
 */
export function stepOutputTokens(
    asked: number | undefined,
    step: number | undefined
): number | undefined {
    if (asked === undefined) return step;
    return step === undefined ? asked : Math.min(asked, step);
}

/** What each refusal rules out for the rest of the call. */
interface Ruled {
    keys: Set<string>;
    providers: Set<string>;
    keyModels: Set<string>;
    providerModels: Set<string>;
    /** Keys that cannot pay: still in for a free model. */
    unpaid: Set<string>;
}

function ruleOut(ruled: Ruled, step: RouteStep, kind: FailureKind): void {
    const key = step.keyId ?? `${step.provider}#`;
    if (kind === "key") ruled.keys.add(key);
    else if (kind === "down") ruled.providers.add(step.provider);
    // A free model refused for payment (OpenRouter on a negative balance)
    // leaves nothing on that key to ask.
    else if ((kind === "credit" || kind === "paid") && step.free) ruled.keys.add(key);
    else if (kind === "credit" || kind === "paid") ruled.unpaid.add(key);
    else if (kind === "busy") ruled.providerModels.add(`${step.provider}/${step.modelId}`);
    else ruled.keyModels.add(`${key}/${step.modelId}`);
}

function noRuling(): Ruled {
    return {
        keys: new Set(),
        providers: new Set(),
        keyModels: new Set(),
        providerModels: new Set(),
        unpaid: new Set()
    };
}

function copyRuling(from: Ruled): Ruled {
    return {
        keys: new Set(from.keys),
        providers: new Set(from.providers),
        keyModels: new Set(from.keyModels),
        providerModels: new Set(from.providerModels),
        unpaid: new Set(from.unpaid)
    };
}

function ruledOut(ruled: Ruled, step: RouteStep): boolean {
    const key = step.keyId ?? `${step.provider}#`;
    return (
        ruled.keys.has(key) ||
        ruled.providers.has(step.provider) ||
        (ruled.unpaid.has(key) && !step.free) ||
        ruled.providerModels.has(`${step.provider}/${step.modelId}`) ||
        ruled.keyModels.has(`${key}/${step.modelId}`)
    );
}

/**
 * The middleware that routes every call of a turn through `steps`, the first
 * being the model chosen. See the file comment for the order of things.
 */
export function routeMiddleware(
    steps: readonly RouteStep[],
    hooks: RouteHooks = {}
): LanguageModelMiddleware {
    const wait = hooks.sleep ?? sleep;
    const origin = steps[0]?.provider ?? "";
    let standing: number | null = null;
    let firstRefusal: FailureKind | null = null;
    /** The step whose answer the turn's later calls carry, reasoning and all:
     *  the chosen one until another answers. */
    let producedBy = 0;
    /** What the turn's refusals settled (`SETTLED`): every call starts from it. */
    const settled = noRuling();
    /** The last of those refusals, for a later call that finds nothing left. */
    let settledError: unknown = null;
    /** When each step was last asked, for its timing. */
    const startedAt = new Map<number, number>();
    /** The note for a step taking over the conversation, or null. */
    const noteFor = (step: RouteStep): string | null => {
        const from = hooks.handoff?.() ?? null;
        if (!from || !hooks.handoffNote) return null;
        if (from.provider === step.provider && from.model === step.modelId) return null;
        return hooks.handoffNote(from);
    };

    // The smallest call each step said was too long for its window, this
    // turn: a later, longer call skips it instead of being refused again.
    const overflowed = new Map<number, number>();
    /** A step refused: remembered, logged with what the provider said, and
     *  reported, before the next step is tried. */
    const refused = (index: number, failure: ProviderFailure, error: unknown) => {
        const step = steps[index]!;
        if (SETTLED.has(failure.kind)) {
            ruleOut(settled, step, failure.kind);
            settledError = error;
        }
        void noteRefusal(subjectOf(step), failure.kind, error, Date.now(), step.free);
        const started = startedAt.get(index);
        hooks.onOutcome?.(index, {
            kind: failure.kind,
            latencyMs: started === undefined ? null : Date.now() - started,
            ttftMs: null
        });
        console.warn(refusalLogLine(step.provider, step.modelId, failure, error));
        hooks.onRefused?.(failure.kind, index);
    };

    async function call<T>(
        params: CallParams,
        run: (model: LanguageModelV4, params: CallParams) => PromiseLike<T>,
        streams: boolean,
        broke?: { index: number; kind: FailureKind | null },
        depth = 0
    ): Promise<T> {
        const signal = params.abortSignal;
        /** Carries on step `index`'s answer on whichever step fits next. */
        const resumeFrom =
            (index: number): Resume =>
            async (error, delivered) => {
                // Bounded across the chain of continuations, not only per stream:
                // a connection that keeps dropping must end somewhere.
                if (depth >= MAX_CONTINUATIONS || signal?.aborted || !continuable(error))
                    return null;
                // A structured answer is not one a second model can finish.
                if (params.responseFormat?.type === "json") return null;
                // A dropped connection leaves the step in, to be asked again.
                const failure = classifyProviderFailure(error);
                const { kind } = failure;
                const wasRefused = ROUTABLE.has(kind);
                if (wasRefused) refused(index, failure, error);
                standing = null;
                const next = delivered.text ? continuationParams(params, delivered.text) : params;
                const answer = await call(
                    next,
                    run,
                    true,
                    { index, kind: wasRefused ? kind : null },
                    depth + 1
                );
                return answer as unknown as StreamResult;
            };
        const attempt = async (index: number): Promise<T> => {
            const step = steps[index]!;
            if (step.spent) throw new NoRouteError("rate");
            const admission: Admission = admit(step.keyId, step.limits);
            if (!admission.ok) throw new Busy(admission.retryInMs);
            const started = Date.now();
            startedAt.set(index, started);
            // Timed once the answer has begun; reported when it ends. A stream
            // that fails before saying anything is a refusal, reported there.
            let firstAt: number | null = null;
            let reported = false;
            const release = () => {
                admission.release();
                if (reported || firstAt === null) return;
                reported = true;
                hooks.onOutcome?.(index, {
                    kind: "ok",
                    latencyMs: Date.now() - started,
                    ttftMs: firstAt - started
                });
            };
            try {
                const result = await run(
                    step.model(),
                    adjust(step, params, origin, index === producedBy, noteFor(step))
                );
                if (streams) {
                    const answered = (await heldStream(
                        result as StreamResult,
                        release,
                        resumeFrom(index)
                    )) as T;
                    firstAt = Date.now();
                    return answered;
                }
                firstAt = Date.now();
                release();
                return result;
            } catch (error) {
                admission.release();
                throw error;
            }
        };

        const ruled = copyRuling(settled);
        // The step whose stream broke is out for the continuation, as a refusal
        // would put it; a dropped connection leaves it in, to be asked again.
        if (broke?.kind) ruleOut(ruled, steps[broke.index]!, broke.kind);
        let lastError: unknown = null;
        let lastKind: FailureKind | null = null;
        /** Every reason a step of this call was refused, for `onlyAfter`. */
        const refusedKinds = new Set<FailureKind>();

        // A later step of the turn goes to the step that answered the first.
        // If that one is refused now - a tool loop that ran into a rate limit
        // halfway - the turn walks the plan again without it rather than
        // ending on a refusal another step could answer.
        const held = standing;
        const cooled: number[] = [];
        /** When each key left out, or refused, for a named limit comes back. */
        const limits: Array<{ resetAt: number; plan: boolean; outOfCredits?: boolean }> = [];
        const crowded: Array<{ index: number; retryInMs: number }> = [];

        // What each refusal excludes is already in `ruled`; beyond that a step
        // fits unless it cannot read a file the call sends, or its window
        // cannot hold the call with its tools. The first step is the one asked
        // for: only one Polar chose is passed over for its window.
        let tokens: number | null = null;
        const tooSmall: number[] = [];
        const holds = (index: number): boolean => {
            const asked = (tokens ??= callTokens(params));
            if ((overflowed.get(index) ?? Number.POSITIVE_INFINITY) <= asked) return false;
            return (index === 0 && !hooks.firstYields) || holdsCall(steps[index]!, asked);
        };
        const fits = (index: number, ignoreWindow = false): boolean => {
            const step = steps[index]!;
            if (ruledOut(ruled, step)) return false;
            if (step.onlyAfter && [...refusedKinds].some((kind) => !step.onlyAfter!.has(kind)))
                return false;
            if (!ignoreWindow && !holds(index)) return false;
            if (index === 0) return true;
            return !step.reads || readsSentFiles(params, step.reads);
        };

        const settle = async (
            index: number,
            ignoreCooling: boolean,
            ignoreWindow = false
        ): Promise<{ value: T } | null> => {
            const step = steps[index]!;
            if (!fits(index, ignoreWindow)) {
                if (!ignoreWindow && fits(index, true)) tooSmall.push(index);
                return null;
            }
            const limited = limitedUntil(subjectOf(step));
            if (limited !== null) {
                limits.push({
                    resetAt: limited,
                    plan: isPlanProvider(step.provider),
                    outOfCredits: step.coolingReason === OUT_OF_CREDITS_REASON
                });
                return null;
            }
            if (!ignoreCooling && coolingOf(subjectOf(step), step.free)) {
                cooled.push(index);
                return null;
            }
            // A stand-in for a picked model that waits for it to be busy is not
            // somewhere else to go: the picked model is retried first.
            const later = steps.some(
                (candidate, other) =>
                    other > index &&
                    !candidate.onlyAfter &&
                    fits(other, ignoreWindow && index !== held)
            );
            let waited = 0;
            for (let retry = 0; ; retry++) {
                try {
                    const value = await attempt(index);
                    // Said once for the turn, not on each of its calls.
                    if (standing !== index) {
                        standing = index;
                        producedBy = index;
                        void noteAnswered(subjectOf(step));
                        hooks.onAnswered?.(index, firstRefusal);
                    }
                    return { value };
                } catch (error) {
                    if (error instanceof Busy) {
                        crowded.push({ index, retryInMs: error.retryInMs });
                        return null;
                    }
                    if (signal?.aborted) throw error;
                    // A rule's stop is the call's answer: no other model is asked.
                    if (ruleStopOf(error)) throw error;
                    const failure = classifyProviderFailure(error);
                    const { kind } = failure;
                    if (isContextOverflow(error)) {
                        // Too long for this model's window, which the catalog
                        // did not know: a model with a larger one takes the
                        // call. The model is not cooled down - it is the
                        // call's size, not the model, that failed.
                        const asked = (tokens ??= callTokens(params));
                        overflowed.set(index, Math.min(overflowed.get(index) ?? asked, asked));
                        console.warn(refusalLogLine(step.provider, step.modelId, failure, error));
                        lastError ??= error;
                        return null;
                    }
                    if (!routes(failure)) {
                        // The first step to refuse the call that way ends it:
                        // the call itself is what is wrong. A stand-in asked
                        // only because an earlier step was refused is that
                        // stand-in not taking it - a 400 from a model the
                        // person never chose must not end a turn another step
                        // can still answer - and the turn, if nothing does,
                        // ends on the earlier refusal, the real reason.
                        if (lastError === null) {
                            // Recorded first when it is not the first step,
                            // so the failure names the model that refused
                            // rather than the one picked.
                            if (index > 0) refused(index, failure, error);
                            throw error;
                        }
                        ruleOut(ruled, step, kind);
                        refused(index, failure, error);
                        return null;
                    }
                    // A limit with a named reset is not worth waiting out here.
                    const limit = usageLimitOf(error);
                    if (limit) limits.push(limit);
                    const retryAfter = retryAfterMs(error);
                    const pause = backoffMs(retry + 1, retryAfter);
                    // A failure nothing explains is asked once more on the same
                    // step before the call moves on: most are a blip.
                    const unexplained = kind === "other" && retry === 0;
                    // The step the turn is on is worth a short wait even when
                    // another could answer.
                    const brief =
                        index === held &&
                        retry === 0 &&
                        RETRYABLE.has(kind) &&
                        pause <= STANDING_WAIT_MS;
                    const mayRetry =
                        !limit &&
                        (unexplained ||
                            brief ||
                            (!later &&
                                RETRYABLE.has(kind) &&
                                retry < RETRY.times &&
                                (retryAfter ?? 0) <= RETRY.mostMs &&
                                waited + pause <= RETRY.totalMs));
                    if (mayRetry) {
                        waited += pause;
                        await wait(pause, signal);
                        continue;
                    }
                    firstRefusal ??= kind;
                    lastError = error;
                    lastKind = kind;
                    refusedKinds.add(kind);
                    ruleOut(ruled, step, kind);
                    refused(index, failure, error);
                    return null;
                }
            }
        };

        // A later step of the turn goes to the step that answered the first,
        // whatever its window is thought to be: it has held the turn so far. If
        // it is refused now, or its own allowance is spent for longer than a
        // moment, the turn walks the plan without it rather than ending on a
        // refusal another step could answer.
        if (held !== null) {
            let done = await settle(held, true, true);
            const slot = crowded.pop();
            if (!done && slot && slot.retryInMs <= STANDING_WAIT_MS) {
                await wait(slot.retryInMs, signal);
                done = await settle(held, true, true);
            }
            if (done) return done.value;
            standing = null;
        }

        // The model picked by hand, on any of its keys. One that is cooling
        // from an earlier refusal is still asked before any model the person
        // did not pick: skipping it sent the turn to stand-ins only, and a
        // stand-in's failure was then reported as the picked model's
        // (BUG-0309). Its own refusal, asked again, is the reason to show.
        const isPicked = (index: number): boolean =>
            !hooks.firstYields &&
            steps[index]!.provider === origin &&
            steps[index]!.modelId === steps[0]!.modelId;
        for (let index = 0; index < steps.length; index++) {
            if (!isPicked(index)) {
                for (const held of cooled.filter(isPicked)) {
                    cooled.splice(cooled.indexOf(held), 1);
                    const done = await settle(held, true);
                    if (done) return done.value;
                }
            }
            const done = await settle(index, false);
            if (done) return done.value;
        }
        // Everything still in was crowded by its own allowance: wait for the
        // first slot that opens, once, rather than refuse a call a key will
        // take in a moment.
        const soonest = crowded
            .filter((entry) => fits(entry.index))
            .sort((a, b) => a.retryInMs - b.retryInMs)[0];
        if (soonest && soonest.retryInMs <= SLOT_WAIT_MS) {
            await wait(soonest.retryInMs, signal);
            const done = await settle(soonest.index, true);
            if (done) return done.value;
        }
        // Everything left was cooling from an earlier refusal: ask them anyway,
        // in order, rather than refuse on what may already have passed - but
        // never a model its provider said it does not serve: that has not passed.
        // The picked model is the exception: its provider's own answer is the
        // reason the reader is shown, not one made up here.
        for (const index of cooled) {
            if (
                !isPicked(index) &&
                coolingOf(subjectOf(steps[index]!), steps[index]!.free)?.kind === "model"
            )
                continue;
            const done = await settle(index, true);
            if (done) return done.value;
        }
        // Nothing asked held the call in its window: ask the largest anyway, so
        // the reader sees the provider's own answer instead of a made-up one.
        if (!lastError && tooSmall.length > 0) {
            const largest = [...tooSmall].sort(
                (a, b) => (steps[b]!.contextTokens ?? 0) - (steps[a]!.contextTokens ?? 0)
            )[0]!;
            const done = await settle(largest, true, true);
            if (done) return done.value;
        }
        // Nothing answered and only limits say why: name the first reset.
        if (limits.length > 0 && (!lastError || usageLimitOf(lastError))) {
            throw new UsageLimitError(
                limits.reduce((first, next) => (next.resetAt < first.resetAt ? next : first))
            );
        }
        if (lastError) throw lastError;
        // Every step left was settled out by an earlier call of this turn: its
        // refusal is the reason, not a limit nobody hit.
        if (settledError) throw settledError;
        throw new NoRouteError(lastKind);
    }

    // A tool call stored without its result - a turn stopped mid-tool - is
    // refused by every provider on every later turn (`tool-pairing.ts`).
    const paired = (params: CallParams): CallParams => {
        const prompt = withPairedToolCalls(params.prompt);
        return prompt === params.prompt ? params : { ...params, prompt };
    };
    return {
        wrapGenerate: ({ params }) =>
            call(paired(params), (model, adjusted) => model.doGenerate(adjusted), false),
        wrapStream: ({ params }) =>
            call(paired(params), (model, adjusted) => model.doStream(adjusted), true)
    };
}

/** A step its own allowance turned away for now. */
class Busy extends Error {
    constructor(readonly retryInMs: number) {
        super("the key is at its own limit");
        this.name = "Busy";
    }
}

/** Every key left is past a limit whose reset is known. Read back by
 *  `usageLimitOf` like the provider's own refusal. */
export class UsageLimitError extends Error {
    readonly statusCode = 429;
    readonly responseBody: string;
    constructor(limit: { resetAt: number; plan: boolean; outOfCredits?: boolean }) {
        super("every key is past its usage limit");
        this.name = "UsageLimitError";
        this.responseBody = JSON.stringify({
            error: {
                type: limit.outOfCredits
                    ? "insufficient_quota"
                    : limit.plan
                      ? "usage_limit_reached"
                      : "rate_limit_exceeded",
                resets_at: Math.ceil(limit.resetAt / 1000)
            }
        });
    }
}

/** Every step was ruled out before any was asked. Classified as a rate limit:
 *  the reader's keys are all at their own allowance. */
export class NoRouteError extends Error {
    readonly statusCode = 429;
    readonly responseBody = JSON.stringify({ error: { code: "rate_limit_exceeded" } });
    constructor(readonly kind: FailureKind | null) {
        super("every key is at its own limit or cooling down");
        this.name = "NoRouteError";
    }
}

function subjectOf(step: RouteStep) {
    return {
        provider: step.provider,
        model: step.modelId,
        keyId: step.keyId,
        coolingUntil: step.coolingUntil,
        coolingReason: step.coolingReason
    };
}

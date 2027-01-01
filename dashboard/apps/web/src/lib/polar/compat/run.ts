/**
 * One compatible-API call, from a translated request to the AI SDK parts it
 * answers with, shared by the Anthropic and the OpenAI routes:
 *
 * 1. the model is routed (`route-model.ts`) and resolved through Polar's
 *    router, so the call gets the same key rotation, cooldowns and fallback
 *    chain a chat turn does;
 * 2. a caller paying with the shared key stops at an administrator's ceiling;
 * 3. the call is one model step with the client's tools declared and none run
 *    here - the client runs them and sends the results back;
 * 4. the stream is read until the model says something, so a refusal that
 *    comes before any output is answered with a real HTTP status instead of a
 *    200 stream that fails at once (free-claude-code holds the preamble the
 *    same way, `api/stream_delivery.py`); a coding tool retries on the status;
 * 5. what the model that actually answered spent is recorded as an `api` call.
 */

import { UNRESTRICTED, allowsFeature, capRouteReasoning } from "@/lib/polar/company/rules";
import { rulesConcern } from "@/lib/polar/rules/guard";
import { enterRuleScope } from "@/lib/polar/rules/scope";
import { quotaError, quotaRetryAfter } from "@/lib/polar/router/quota";
import { withPairedToolCalls } from "@/lib/polar/tool-pairing";
import type { z } from "zod";
import { rateLimit } from "@/lib/rate-limit-service";
import { readCappedBody } from "@/lib/request-body";
import { polarRouting } from "@/lib/polar/router/store";
import { AUTO_ALIAS, type SdkReasoning } from "@/lib/polar/routing";
import type { TurnSignals } from "@/lib/polar/automatic";
import type { CompatCaller } from "@/lib/polar/compat/auth";
import { addRunTokens, noteRunLimit } from "@/lib/polar/compat/run-records";
import { classifyProviderFailure, PLAN_LIMIT_MESSAGE } from "@/lib/polar/provider-failure";
import type { SdkToolChoice } from "@/lib/polar/compat/anthropic-request";
import {
    choiceFor,
    routeFor,
    routeReasoning,
    type CompatRoute
} from "@/lib/polar/compat/route-model";
import {
    encodeToolNames,
    toolNameCodec,
    toolNamesOf,
    type ToolNameCodec
} from "@/lib/polar/compat/tool-names";
import { noteAppError } from "@/lib/polar/gateway/app-errors";
import {
    answerTiming,
    answerUsage,
    polarLimitReached,
    recordPolarUsage,
    routeRecord
} from "@/lib/polar/usage";
import { isStepCount, streamText, type ModelMessage, type TextStreamPart, type ToolSet } from "ai";
import {
    compatError,
    isCompatError,
    providerError,
    refusalError,
    type CompatError,
    type FailedModel
} from "@/lib/polar/compat/errors";
import {
    answeredBy,
    failedTurn,
    polarCatalogue,
    resolvePolarModel,
    type ResolvedModel
} from "@/lib/polar/models";
import { fallbackDetailOn } from "@/lib/polar/router/detail-setting";
import { routingHeaders } from "@/lib/polar/router/headers";
import { contextWindowOf } from "@/lib/polar/compaction";
import { apiConversation } from "@/lib/polar/router/sticky";
import { taskTypeOf, type TaskType } from "@/lib/polar/router/scoring";
import { sendsImages, type CallNeeds } from "@/lib/polar/router/capabilities";
import {
    gatewayAdmission,
    profileModel,
    usageClient,
    withProfilePrompt
} from "@/lib/polar/gateway/call";
import { requestTags } from "@/lib/polar/gateway/tags";
import { answeredHeaders } from "@/lib/polar/gateway/answer-headers";
import { resolveAppCall } from "@/lib/polar/gateway/app-plan";
import { routesAsUsual } from "@/lib/polar/gateway/app-resolve";
import type { AppRules } from "@/lib/polar/gateway/app-rules";
import { gatewaySettings } from "@/lib/polar/gateway/settings";
import {
    CACHE_HEADER,
    cacheEligible,
    cacheKey,
    responseCache,
    storedPart,
    type CachedAnswer
} from "@/lib/polar/gateway/cache";

export type Part = TextStreamPart<ToolSet>;

/** Calls one key's owner may make a minute. A coding tool fires a few per
 *  turn (the answer, a title, a token count), so this is well above a person
 *  typing and well below a runaway loop. */
const CALLS_PER_MINUTE = 120;

/** Most bytes a request body may hold: a long session with screenshots. */
export const COMPAT_BODY_MAX = 32 * 1024 * 1024;

/** The request body read and checked, or why it cannot be. */
export async function readJsonBody<Schema extends z.ZodTypeAny>(
    request: Request,
    schema: Schema,
    /** Given, the request's tags are put on it (`gateway/tags.ts`). */
    caller?: CompatCaller
): Promise<z.infer<Schema> | CompatError> {
    const bytes = await readCappedBody(request, COMPAT_BODY_MAX);
    if (!bytes) return compatError("request_too_large", "The request body is too large.");
    let json: unknown;
    try {
        json = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return compatError("invalid_request_error", "The request body is not valid JSON.");
    }
    // Before the schema, which may drop fields it does not know.
    if (caller)
        caller.tags = requestTags(request.headers, (json as { metadata?: unknown } | null)?.metadata);
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const where = issue?.path.join(".") || "body";
        return compatError("invalid_request_error", `${where}: ${issue?.message ?? "invalid"}`);
    }
    return parsed.data;
}

export interface CompatCall {
    caller: CompatCaller;
    /** The model id the client sent. */
    model: string;
    /** Several in order, where the wire takes a list (`models`); an app's only. */
    models?: readonly string[] | null;
    /** The effort the client asked for. */
    reasoning: SdkReasoning | undefined;
    messages: ModelMessage[];
    tools?: ToolSet;
    toolChoice?: SdkToolChoice;
    maxOutputTokens?: number;
    temperature?: number;
    topP?: number;
    topK?: number;
    presencePenalty?: number;
    frequencyPenalty?: number;
    seed?: number;
    stopSequences?: string[];
    signal: AbortSignal;
    /** The request's headers: the task type (`X-Polar-Task-Type`) and the
     *  conversation id a client names (`X-Polar-Session`). */
    headers?: Headers;
    /** The request's own Fusion panel, for a `fusion` model id. */
    fusion?: import("@/lib/polar/quality/settings-shared").FusionRequest;
}

/** The task type a request's `X-Polar-Task-Type` header names. Pure. */
export function taskTypeHeader(headers: Headers | undefined): TaskType {
    return taskTypeOf(headers?.get("x-polar-task-type"));
}

/** What a call needs of the model it lands on. Pure. */
export function needsOf(call: Pick<CompatCall, "tools" | "messages">): CallNeeds {
    return {
        tools: call.tools !== undefined && Object.keys(call.tools).length > 0,
        vision: sendsImages(call.messages)
    };
}

/** What Automatic reads of a turn, from the messages sent. Pure. */
export function signalsOf(messages: readonly ModelMessage[], tools: boolean): TurnSignals {
    let contextChars = 0;
    let lastChars = 0;
    let files = 0;
    let calls = tools;
    for (const message of messages) {
        if (message.role === "tool") calls = true;
        const parts =
            typeof message.content === "string"
                ? [{ type: "text", text: message.content }]
                : message.content;
        let chars = 0;
        let attached = 0;
        for (const part of parts) {
            if (part.type === "text" && "text" in part) chars += part.text.length;
            else if (part.type === "image" || part.type === "file") attached += 1;
            else if (part.type === "tool-call") calls = true;
        }
        contextChars += chars;
        if (message.role === "user") {
            lastChars = chars;
            files = attached;
        }
    }
    return { files, tools: calls, contextChars, lastChars, agentic: tools };
}

export interface PreparedCall {
    resolved: ResolvedModel;
    reasoning: SdkReasoning | undefined;
}

/** The model a failed call names: the step that refused last, which is not
 *  always the one asked for (`failedTurn`). */
function failedModelOf(resolved: ResolvedModel): FailedModel {
    const { option } = failedTurn(resolved);
    return { provider: option.providerName, model: option.name };
}

/** Whether a call runs only on the model it names: a native session's call
 *  to one model by its id, or a repository run's on the model it was given. Automatic, a routing alias, a tier and Fusion are
 *  routing the caller asked for. Pure. */
export function exactPick(
    caller: Pick<CompatCaller, "sessionId" | "runId">,
    route: Pick<CompatRoute, "via" | "choice">
): boolean {
    return (
        (caller.sessionId !== null || (caller.runId ?? null) !== null) &&
        route.via === "direct" &&
        route.choice.provider !== "fusion"
    );
}

/** The model a call runs on, or why it cannot run. */
export async function prepareCall(call: CompatCall): Promise<PreparedCall | CompatError> {
    const prepared = await preparedCall(call);
    if (isCompatError(prepared)) noteAppError(call.caller, prepared);
    return prepared;
}

async function preparedCall(call: CompatCall): Promise<PreparedCall | CompatError> {
    const { userId, access } = call.caller;
    const limited = await rateLimit(`polar-api:${userId}`, CALLS_PER_MINUTE, 60_000);
    if (!limited.ok) {
        return compatError(
            "rate_limit_error",
            "Too many requests to Polar from this account. Try again shortly.",
            Math.ceil(limited.retryAfterMs / 1000)
        );
    }
    // The key's own limit and its client profile's monthly ceilings.
    const admitted = await gatewayAdmission(call.caller);
    if (admitted) return admitted;
    // A call from a Code session is Code; any other is Chat.
    const feature = call.caller.runId ? "code" : "chat";
    if (!allowsFeature(access.company ?? UNRESTRICTED, feature)) {
        return compatError("permission_error", "Your organization has turned this off for this account.");
    }
    const app = call.caller.profile?.app;
    if (app) {
        if (app.maxOutputTokens !== null)
            call.maxOutputTokens = Math.min(
                call.maxOutputTokens ?? app.maxOutputTokens,
                app.maxOutputTokens
            );
        const requested = appModel(call, app);
        if (!routesAsUsual(app, requested)) return prepareAppCall(call, app, requested);
    } else if (!call.model.trim() && !call.caller.profile?.model?.trim()) {
        return compatError("invalid_request_error", "model: is required.");
    }
    // The deployment's own model servers route like any provider (`polarCatalogue`).
    const [routing, options] = await Promise.all([
        polarRouting(userId),
        polarCatalogue(userId, access)
    ]);
    // A profile that pins a model runs every call on it, whatever was asked.
    const route = routeFor(
        // An app may leave the model out or ignore the one asked: Automatic.
        app ? (appModel(call, app) as string) || AUTO_ALIAS : profileModel(call.caller, call.model),
        routing,
        options
    );
    if (route === "unknown_model" || route === "unknown_profile") return refusalError(route);
    // A Polar Code session that names a model gets that model and no other:
    // its transcript cannot show that another answered, and a Venice pick
    // answered by another provider's model read as Venice (BUG-0309). An API
    // key's caller keeps the fallbacks, named in the routing headers.
    const exact = exactPick(call.caller, route);
    // The effort only picks Automatic's intelligence here; the router applies
    // the route's preference to the first step itself (`ResolveOptions`).
    const resolved = await resolvePolarModel(
        userId,
        choiceFor(route, routeReasoning(route, call.reasoning)),
        signalsOf(call.messages, call.tools !== undefined),
        access,
        {
            keyId: route.keyId,
            reasoning: route.forceOff ? "off" : route.preference,
            fallBack: !exact,
            exact,
            planAccounts: Boolean(call.caller.runId),
            ...(route.choice.provider === "fusion"
                ? { fusion: { request: call.fusion, surface: "api" as const } }
                : {}),
            ask: {
                conversation: apiConversation(call.headers, call.messages),
                taskType: taskTypeHeader(call.headers),
                needs: needsOf(call),
                surface: "api"
            }
        }
    );
    if (typeof resolved === "string") return refusalError(resolved);
    // Every key past its own cap: 429 quota_exceeded with when one comes back.
    const quotaWait = await quotaRetryAfter(resolved.routed, resolved.standIns);
    if (quotaWait !== null) return quotaError(quotaWait);
    if (resolved.credential.source === "instance" && (await polarLimitReached(userId))) {
        return compatError(
            "rate_limit_error",
            "This account has reached the usage limit an administrator set for the shared model key."
        );
    }
    return { resolved, reasoning: capRouteReasoning(call.reasoning, resolved.option.maxEffort) };
}

/** What an app's call asks for: the app's pinned model, else what the code
 *  named, when it may. */
function appModel(call: CompatCall, rules: AppRules): string | readonly string[] {
    const pinned = call.caller.profile?.model?.trim();
    if (pinned) return pinned;
    if (!rules.codeChooses) return "";
    if (call.models?.length) return call.models;
    return call.model.trim().toLowerCase() === "polar/auto" ? "" : call.model.trim();
}

/** An app's call: its own models in its own order. */
async function prepareAppCall(
    call: CompatCall,
    rules: AppRules,
    requested: string | readonly string[]
): Promise<PreparedCall | CompatError> {
    const { userId, access, profile } = call.caller;
    const signals = signalsOf(call.messages, call.tools !== undefined);
    const resolved = await resolveAppCall({
        userId,
        access,
        profileId: profile!.id,
        rules,
        requested,
        needs: {
            ...needsOf(call),
            reasoning: call.reasoning !== undefined && call.reasoning !== "none",
            // About four characters a token: only a window far too small is left out.
            tokens: Math.ceil(signals.contextChars / 4)
        },
        ask: {
            conversation: apiConversation(call.headers, call.messages),
            taskType: taskTypeHeader(call.headers),
            needs: needsOf(call),
            surface: "api"
        }
    });
    if (isCompatError(resolved)) return resolved;
    const quotaWait = await quotaRetryAfter(resolved.routed, resolved.standIns);
    if (quotaWait !== null) return quotaError(quotaWait);
    if (resolved.credential.source === "instance" && (await polarLimitReached(userId))) {
        return compatError(
            "rate_limit_error",
            "This account has reached the usage limit an administrator set for the shared model key."
        );
    }
    return { resolved, reasoning: capRouteReasoning(call.reasoning, resolved.option.maxEffort) };
}

/** What the model may write: what the client asked, never past what the
 *  model declares it can. */
function outputTokens(asked: number | undefined, declared: number | undefined): number | undefined {
    if (asked === undefined) return undefined;
    return declared && declared > 0 ? Math.min(asked, declared) : asked;
}

/** The parts with every tool name back in the client's own spelling. */
function decodedParts(iterator: AsyncIterator<Part>, codec: ToolNameCodec): AsyncIterator<Part> {
    if (!codec.hasAliases) return iterator;
    return {
        async next() {
            const next = await iterator.next();
            if (next.done) return next;
            const part = next.value;
            if (part.type === "tool-input-start" || part.type === "tool-call") {
                return {
                    done: false,
                    value: { ...part, toolName: codec.decode(part.toolName) } as Part
                };
            }
            return next;
        },
        return: async (value?: unknown) =>
            (await iterator.return?.(value)) ?? { done: true as const, value: undefined }
    };
}

/** Whether a part is the model saying something, which ends the preamble. */
const speaks = (part: Part) =>
    part.type !== "start" &&
    part.type !== "start-step" &&
    part.type !== "raw" &&
    part.type !== "text-start";

export interface OpenedCall {
    parts: AsyncGenerator<Part>;
    /** Records what the answer spent; called once with the `finish` part. */
    record: (finish: Extract<Part, { type: "finish" }>) => void;
    /** Answered from the gateway's response cache: no provider was called. */
    cached?: boolean;
    /** The route the call took (`router/headers.ts`), once the model spoke. */
    headers?: Record<string, string>;
}

/** `response` with the routing headers of the call it answers. */
export function withRouteHeaders(
    response: Response,
    opened: Pick<OpenedCall, "headers" | "cached">
): Response {
    const merged = new Headers(response.headers);
    for (const [name, value] of Object.entries(opened.headers ?? {})) merged.set(name, value);
    // Whether the gateway's response cache answered, on every wire alike.
    merged.set(CACHE_HEADER, opened.cached ? "hit" : "miss");
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: merged
    });
}

/** The steps of a call that refused before it was answered, or all of them. */
function passedOver(resolved: ResolvedModel) {
    const routed = resolved.routed;
    if (!routed) return [];
    return routed.answered() ? routed.passedOver() : routed.refusals();
}

/** The routing headers for a call that has started answering. */
export function callHeaders(resolved: ResolvedModel, detail: boolean): Record<string, string> {
    const routed = resolved.routed;
    const answered = routed?.answered() ?? null;
    const passed = passedOver(resolved);
    const timings = routed?.attempts() ?? [];
    const via = answered ?? (routed ? null : resolved);
    const who = via ? { provider: via.option.provider, model: via.option.model } : null;
    const trail = routingHeaders(
        via
            ? {
                  provider: via.option.provider,
                  model: via.option.model,
                  window: contextWindowOf({
                      provider: via.option.providerContextTokens,
                      catalogue: via.option.contextTokens
                  })
              }
            : null,
        passed.map(({ step, kind }) => ({
            provider: step.option.provider,
            model: step.option.model,
            kind,
            keyId: step.credential.keyId ?? null,
            keyName: step.credential.keyName ?? null,
            keySource: step.credential.source,
            latencyMs:
                timings.find((entry) => entry.step === step && entry.timing.kind === kind)?.timing
                    .latencyMs ?? null
        })),
        detail
    );
    return { ...trail, ...answeredHeaders(who, passed.length) };
}

/** How the finish reasons that end a complete answer read; anything else
 *  (an error, a provider's own reason) is never cached. */
const COMPLETE = new Set(["stop", "length", "tool-calls"]);

/** A cached answer as an opened call: its parts replayed, recorded as a
 *  cached request with no tokens. */
function replayed(call: CompatCall, hit: CachedAnswer): OpenedCall {
    async function* parts(): AsyncGenerator<Part> {
        yield { type: "start" } as Part;
        yield* hit.parts;
    }
    let recorded = false;
    return {
        cached: true,
        headers: answeredHeaders(hit, 0),
        parts: parts(),
        record: () => {
            if (recorded) return;
            recorded = true;
            void recordPolarUsage({
                userId: call.caller.userId,
                threadId: null,
                messageId: null,
                provider: hit.provider,
                model: hit.model,
                payer: hit.payer,
                usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
                surface: "api",
                gateway: usageClient(call.caller),
                cached: true
            }).catch((error: unknown) => {
                console.error(
                    "polar api: usage not recorded",
                    error instanceof Error ? error.message : error
                );
            });
        }
    };
}

/** The answer for a refusal that came before any output. A run left with no
 *  plan to spend has it written on its row, so its failure says so. */
async function failedCall(
    call: CompatCall,
    resolved: ResolvedModel,
    error: unknown
): Promise<CompatError> {
    noteAppError(call.caller, providerError(error));
    const runId = call.caller.runId;
    if (runId) {
        const { message } = providerError(error);
        if (message.startsWith(PLAN_LIMIT_MESSAGE)) await noteRunLimit(runId, message);
    }
    return {
        ...providerError(error, failedModelOf(resolved)),
        headers: callHeaders(resolved, await fallbackDetailOn())
    };
}

/**
 * Starts the call and reads it until the model speaks. A failure before that
 * is returned as an error to answer with; after it, the failure arrives as an
 * `error` part for the wire to put in its own shape.
 */
export async function openCall(
    call: CompatCall,
    prepared: PreparedCall
): Promise<OpenedCall | CompatError> {
    const { resolved, reasoning } = prepared;
    // Rules that name a key follow this request into every call it makes.
    enterRuleScope({ apiKeyId: call.caller.keyId });
    if (resolved.routed) resolved.routed.context.surface = "api";
    // A stored answer passed no rule of today's: none is replayed or kept
    // while one could concern the caller.
    const ruled = await rulesConcern(call.caller.userId).catch(() => true);
    // The client profile's prompt goes first; the client cannot remove it.
    const messages = withProfilePrompt(call.caller.profile, call.messages);
    const settings = (await gatewaySettings()).cache;
    const key =
        !ruled && cacheEligible(settings, call.caller.cache ?? null, call.temperature)
            ? cacheKey({
                  ownerId: call.caller.userId,
                  profileId: call.caller.profile?.id ?? null,
                  // An app's rules are part of the question: changed access or
                  // order must not be answered from before the change.
                  profilePrompt: `${call.caller.profile?.systemPrompt ?? ""}${JSON.stringify(call.caller.profile?.app ?? "")}`,
                  model: call.models?.join(",") || profileModel(call.caller, call.model),
                  messages: call.messages,
                  tools: call.tools,
                  toolChoice: call.toolChoice,
                  reasoning,
                  maxOutputTokens: call.maxOutputTokens,
                  temperature: call.temperature,
                  topP: call.topP,
                  topK: call.topK,
                  presencePenalty: call.presencePenalty,
                  frequencyPenalty: call.frequencyPenalty,
                  seed: call.seed,
                  stopSequences: call.stopSequences
              })
            : null;
    if (key) {
        const hit = responseCache(settings).get(key, call.caller.userId);
        if (hit) return replayed(call, hit);
    }
    const codec = toolNameCodec(toolNamesOf(call));
    const wire = encodeToolNames(
        { messages, tools: call.tools, toolChoice: call.toolChoice },
        codec
    );
    const startedAt = Date.now();
    let firstTokenAt: number | undefined;
    const result = streamText({
        model: resolved.model,
        // A client's history with a call and no result is answered as
        // interrupted rather than refused (`tool-pairing.ts`).
        messages: withPairedToolCalls(wire.messages),
        // Every wire carries system text as messages (Anthropic's `system`,
        // OpenAI's system and developer turns, a client profile's prompt), and
        // the AI SDK refuses those in `messages` unless told they belong there.
        allowSystemInMessages: true,
        tools: wire.tools,
        toolChoice: wire.toolChoice,
        maxOutputTokens: outputTokens(call.maxOutputTokens, resolved.option.outputTokens),
        temperature: call.temperature,
        topP: call.topP,
        topK: call.topK,
        presencePenalty: call.presencePenalty,
        frequencyPenalty: call.frequencyPenalty,
        seed: call.seed,
        stopSequences: call.stopSequences,
        // What the client asked; the router turns it into each step's effort.
        reasoning,
        // The router already retries and walks the keys and the fallbacks; a
        // retry here would walk the whole plan again.
        maxRetries: 0,
        // One step: the client runs its own tools.
        stopWhen: isStepCount(1),
        abortSignal: call.signal,
        // Failures reach the wire as `error` parts; the log line is ours.
        onError: ({ error }) => {
            const failure = classifyProviderFailure(error);
            console.warn(
                `polar api: call failed (${failure.kind}, ${failure.status ?? "no status"})`
            );
        }
    });
    const iterator = decodedParts(result.fullStream[Symbol.asyncIterator](), codec);
    const held: Part[] = [];
    for (;;) {
        let next: IteratorResult<Part>;
        try {
            next = await iterator.next();
        } catch (error) {
            return failedCall(call, resolved, error);
        }
        if (next.done) break;
        if (next.value.type === "error") {
            await iterator.return?.();
            return failedCall(call, resolved, next.value.error);
        }
        held.push(next.value);
        if (speaks(next.value)) {
            firstTokenAt = Date.now();
            break;
        }
    }
    // What the answer is remembered as, while it fits a cache entry.
    let kept: Part[] | null = key ? [] : null;
    let keptChars = 0;
    const keptMost = (settings.maxMegabytes * 1024 * 1024) / 10;
    const keep = (part: Part) => {
        if (!kept) return;
        const stored = storedPart(part);
        if (!stored) return;
        keptChars += "text" in stored && typeof stored.text === "string" ? stored.text.length : 64;
        if (keptChars > keptMost) {
            kept = null;
            return;
        }
        kept.push(stored);
        if (stored.type === "finish" && key && COMPLETE.has(String(stored.finishReason))) {
            const answered = answeredBy(resolved);
            responseCache(settings).set(key, call.caller.userId, {
                parts: kept,
                provider: answered.option.provider,
                model: answered.option.model,
                payer: answered.credential.source
            });
        }
    };
    // Characters the model has written, for a call its client leaves.
    let written = 0;
    const count = (part: Part) => {
        if (part.type === "text-delta" || part.type === "reasoning-delta") written += part.text.length;
        else if (part.type === "tool-input-delta") written += part.delta.length;
    };
    async function* parts(): AsyncGenerator<Part> {
        // Whether the answer ended by itself, well or badly.
        let ended = false;
        try {
            for (const part of held) {
                count(part);
                keep(part);
                yield part;
            }
            for (;;) {
                let next: IteratorResult<Part>;
                try {
                    next = await iterator.next();
                } catch (error) {
                    kept = null;
                    ended = !call.signal.aborted;
                    yield { type: "error", error };
                    return;
                }
                if (next.done) {
                    ended = !call.signal.aborted;
                    return;
                }
                count(next.value);
                if (next.value.type === "finish" || next.value.type === "error") ended = true;
                if (next.value.type === "error" || next.value.type === "abort") kept = null;
                else keep(next.value);
                yield next.value;
            }
        } finally {
            // A client that hangs up still spent tokens: counted by estimate,
            // so leaving early is not a way around a key's or an app's limits.
            // After a finish this records nothing (`recorded`).
            if (!ended) {
                void iterator.return?.();
                record({
                    type: "finish",
                    totalUsage: {
                        inputTokens: Math.ceil(signalsOf(call.messages, false).contextChars / 4),
                        outputTokens: Math.ceil(written / 4)
                    }
                } as Extract<Part, { type: "finish" }>);
            }
        }
    }
    let recorded = false;
    const record = (finish: Extract<Part, { type: "finish" }>) => {
        if (recorded) return;
        recorded = true;
        const answered = answeredBy(resolved);
        const usage = answerUsage(finish.totalUsage, answered.option);
        if (call.caller.runId)
            void addRunTokens(call.caller.runId, usage.inputTokens, usage.outputTokens);
        void recordPolarUsage({
            userId: call.caller.userId,
            threadId: null,
            messageId: null,
            provider: answered.option.provider,
            model: answered.option.model,
            payer: answered.credential.source,
            usage,
            ...routeRecord(resolved),
            fallbacks: passedOver(resolved).length,
            timing: answerTiming(startedAt, firstTokenAt, Date.now()),
            surface: "api",
            gateway: usageClient(call.caller)
        }).catch((error: unknown) => {
            console.error(
                "polar api: usage not recorded",
                error instanceof Error ? error.message : error
            );
        });
    };
    // The model has spoken: who answered and what was passed over is known.
    return { parts: parts(), record, headers: callHeaders(resolved, await fallbackDetailOn()) };
}

/** The frames a wire writes for each moment of the answer. */
export interface WireWriter<Frame> {
    start(): Frame[];
    part(part: Part): Frame[];
    finish(finish: Extract<Part, { type: "finish" }>): Frame[];
    error(error: CompatError): Frame[];
}

/** Every frame of an answer, in order, ending at its finish or its failure. */
export async function* answerFrames<Frame>(
    opened: OpenedCall,
    writer: WireWriter<Frame>
): AsyncGenerator<Frame> {
    yield* writer.start();
    for await (const part of opened.parts) {
        if (part.type === "error") {
            yield* writer.error(providerError(part.error));
            return;
        }
        if (part.type === "abort") return;
        if (part.type === "finish") {
            opened.record(part);
            yield* writer.finish(part);
            return;
        }
        yield* writer.part(part);
    }
    // The stream ended without a finish: the provider hung up.
    yield* writer.error(
        compatError("api_error", "The model stopped answering before it finished.")
    );
}

/** Every frame, for an answer that is not streamed. */
export async function allFrames<Frame>(frames: AsyncGenerator<Frame>): Promise<Frame[]> {
    const out: Frame[] = [];
    for await (const frame of frames) out.push(frame);
    return out;
}

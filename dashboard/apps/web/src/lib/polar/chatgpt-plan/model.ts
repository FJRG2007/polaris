/**
 * "ChatGPT (your plan)" in Polar Chat: a turn on the models the person's
 * ChatGPT plan offers through Codex, called the way OpenCode's Codex login
 * calls it - the Responses API at `chatgpt.com/backend-api/codex`, the plan's
 * access token as the bearer and its account id in a header - so the turn runs
 * through the same `streamText`, router, approvals and saved history as any
 * other model, with Polar's own tools.
 *
 * The token is the one the Codex sign-in stored for Polar Code, read on every
 * request through `planAccess`, which renews it first when it is about to end
 * (a refresh token is single use, so there is one renewal at a time). Each
 * stored sign-in is its own account: a model is routed with the credential of
 * the account that lists it. A login
 * the issuer refuses for good answers 401 and the turn says the sign-in expired.
 *
 * Server-only.
 */

import type { LanguageModel } from "ai";
import { createHash } from "node:crypto";
import { createOpenAI } from "@ai-sdk/openai";
import { planAccess } from "@/lib/agents/chatgpt-plan-credential";
import type { NativeModel } from "@/lib/agents/native-models";
import { planCredential } from "@/lib/agents/plan-models";
import { configuredFetch } from "@/lib/safe-fetch";
import { statelessResponses } from "@/lib/polar/cloud-gateways";
import type { PolarProviderOption } from "@/lib/polar/models";
import {
    CHATGPT_PLAN_PROVIDER,
    isChatgptPlanProvider,
    planAccountOf,
    planProviderFor,
    planProviderOf
} from "@/lib/polar/chatgpt-plan/accounts";

export { CHATGPT_PLAN_PROVIDER, isChatgptPlanProvider, planAccountOf, planProviderFor, planProviderOf };

export const CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex";
/** Sent as `originator`, the way Codex's own CLI names itself. */
const ORIGINATOR = "codex_cli_rs";
const CONTEXT_TOKENS = 272_000;
const STREAM_MS = 15 * 60_000;

/** One ChatGPT account as a provider in the picker, named for the account
 *  ("ChatGPT Team - name"). Nothing is spent from any key. Pure. */
export function chatgptPlanProvider(
    account: { readonly id: string; readonly label: string },
    models: readonly NativeModel[],
    note?: string
): PolarProviderOption {
    const provider = planProviderOf(account.id);
    return {
        provider,
        name: account.label,
        payers: ["own"],
        models: models.map((entry) => ({
            provider,
            providerName: account.label,
            model: entry.id,
            name: entry.name,
            reasoning: true,
            attachment: false,
            contextTokens: CONTEXT_TOKENS,
            providerContextTokens: null,
            costInput: null,
            costOutput: null,
            inputs: [],
            releaseDate: null
        })),
        ...(note ? { note } : {})
    };
}

/** Fields the Codex backend refuses on a Responses call. */
const REFUSED_FIELDS = ["max_output_tokens", "max_tool_calls", "temperature", "top_p", "truncation", "metadata", "prompt_cache_retention"];

const textOf = (content: unknown): string =>
    typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((part) => (part && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "")).join("\n")
          : "";

/**
 * The body Codex's backend takes: `instructions` carries the system prompt
 * (the backend requires it, and does not read a system item in `input`),
 * nothing is stored, the answer streams, reasoning travels encrypted, and the
 * fields it refuses are dropped. Pure.
 *
 * Every turn of one conversation carries the same `prompt_cache_key`, as Codex
 * sends its conversation id there. Without it the backend routes each turn
 * anywhere and reads none of it from cache: a review that re-sends ninety
 * thousand tokens a turn then spends the plan's whole window in a few runs.
 * The key is the caller's own when it sent one, else a hash of what does not
 * change between the turns of a conversation - its instructions and its first
 * item.
 */
export function codexRequestBody(raw: string): string {
    let body: Record<string, unknown>;
    try {
        body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
        return raw;
    }
    const input = Array.isArray(body.input) ? (body.input as Record<string, unknown>[]) : [];
    const system: string[] = typeof body.instructions === "string" && body.instructions ? [body.instructions] : [];
    const rest = input.filter((item) => {
        if (item?.role !== "system" && item?.role !== "developer") return true;
        const text = textOf(item.content);
        if (text) system.push(text);
        return false;
    });
    for (const field of REFUSED_FIELDS) delete body[field];
    const include = Array.isArray(body.include) ? (body.include as string[]) : [];
    const instructions = system.join("\n\n") || "You are a helpful assistant.";
    return JSON.stringify({
        ...body,
        input: rest,
        instructions,
        prompt_cache_key: conversationKey(body.prompt_cache_key, instructions, rest[0]),
        store: false,
        stream: true,
        include: include.includes("reasoning.encrypted_content") ? include : [...include, "reasoning.encrypted_content"]
    });
}

/** The cache key of a conversation: the one given, else one derived from its
 *  instructions and first item, which every later turn repeats as they were. */
export function conversationKey(given: unknown, instructions: string, first: unknown): string {
    if (typeof given === "string" && given.trim()) return given.trim().slice(0, 64);
    return createHash("sha256")
        .update(instructions)
        .update("\0")
        .update(JSON.stringify(first ?? null))
        .digest("hex")
        .slice(0, 32);
}

/** The cache key a request body carries, for the session headers Codex sends with it. */
function cacheKeyOf(body: unknown): string | null {
    if (typeof body !== "string") return null;
    try {
        const key = (JSON.parse(body) as { prompt_cache_key?: unknown }).prompt_cache_key;
        return typeof key === "string" && key ? key : null;
    } catch {
        return null;
    }
}

const refused = (status: number, message: string): Response =>
    new Response(JSON.stringify({ error: { message } }), { status, headers: { "content-type": "application/json" } });

/**
 * The whole answer inside a stream of it. The backend only streams, so a call
 * that asked for one answer (a title, a summary) is given the response the
 * stream ends with; its items are taken from the events that closed them when
 * the last one carries none. The stream's own failure stays a failure. Pure.
 */
export function wholeAnswer(stream: string): { status: number; body: unknown } {
    const items: unknown[] = [];
    for (const line of stream.split("\n")) {
        if (!line.startsWith("data:")) continue;
        let event: { type?: string; item?: unknown; response?: { output?: unknown[]; error?: unknown }; message?: string };
        try {
            event = JSON.parse(line.slice(5)) as typeof event;
        } catch {
            continue;
        }
        if (event.type === "response.output_item.done") items.push(event.item);
        if (event.type === "response.completed" || event.type === "response.incomplete") {
            const output = event.response?.output?.length ? event.response.output : items;
            return { status: 200, body: { ...event.response, output } };
        }
        if (event.type === "response.failed" || event.type === "error") {
            const error = event.response?.error ?? { message: event.message ?? "The provider answered with an error." };
            return { status: 502, body: { error } };
        }
    }
    return { status: 502, body: { error: { message: "The answer was cut before it ended." } } };
}

const wantsStream = (body: unknown): boolean => {
    try {
        return typeof body !== "string" || (JSON.parse(body) as { stream?: unknown }).stream === true;
    } catch {
        return true;
    }
};

/** Every request carries the plan's own token and account, read now. A plan
 *  that is gone or lapsed answers 401 without leaving the server, which the
 *  turn reports as a sign-in to renew. */
export function chatgptPlanFetch(userId: string, account?: string): typeof fetch {
    const guarded = configuredFetch(STREAM_MS);
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
        const access = await planAccess(userId, { account });
        if (access.state === "expired") return refused(401, "ChatGPT plan sign-in expired");
        if (access.state === "unreachable") return refused(503, "ChatGPT plan sign-in could not be renewed");
        const credential = access.state === "ready" ? planCredential(access.stored) : null;
        if (!credential) return refused(401, "ChatGPT plan is not signed in");
        const headers = new Headers(init?.headers);
        headers.set("authorization", `Bearer ${credential.token}`);
        headers.set("originator", ORIGINATOR);
        headers.set("openai-beta", "responses=experimental");
        headers.set("accept", "text/event-stream");
        if (credential.accountId) headers.set("chatgpt-account-id", credential.accountId);
        const body = typeof init?.body === "string" ? codexRequestBody(init.body) : init?.body;
        const key = cacheKeyOf(body);
        if (key && !headers.has("session_id")) headers.set("session_id", key);
        const response = await guarded(input, { ...init, headers, body });
        if (!response.ok || wantsStream(init?.body)) return response;
        const whole = wholeAnswer(await response.text());
        return new Response(JSON.stringify(whole.body), {
            status: whole.status,
            headers: { "content-type": "application/json" }
        });
    }) as typeof fetch;
}

/** A model on one of the person's ChatGPT accounts (`account` is its row id;
 *  absent, the first by priority). */
export function chatgptPlanLanguageModel(userId: string, model: string, account?: string): LanguageModel {
    // Stateless from the client on: the backend stores nothing, so an earlier
    // answer goes back whole, never as a reference to a stored item.
    const client = createOpenAI({
        name: CHATGPT_PLAN_PROVIDER,
        baseURL: CODEX_BASE_URL,
        // The real token is set per request above; this satisfies the client's own check.
        apiKey: "chatgpt-plan",
        fetch: chatgptPlanFetch(userId, account)
    });
    return statelessResponses(client.responses(model));
}

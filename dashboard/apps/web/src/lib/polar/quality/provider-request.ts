/**
 * What each provider family needs a Chat Completions request to look like,
 * applied at the one place every OpenAI-compatible call leaves Polar: the
 * fetch its client is built with (`models.ts`).
 *
 * The AI SDK writes the request OpenAI's way, and a family that differs
 * refuses it, or answers worse, in ways the router reads as the provider
 * failing:
 *
 * - NVIDIA NIM and AMD's endpoints run tool calls one at a time; a request
 *   that leaves parallel calls on gets malformed calls back. They are asked
 *   with `parallel_tool_calls: false`.
 * - Mistral, Groq and Cerebras refuse a message carrying a key they do not
 *   know (`reasoning_content`, `reasoning`, `refusal`, ...), which a replayed
 *   reasoning model's history does carry. Messages keep only the keys these
 *   APIs read.
 * - OpenAI's reasoning families (gpt-5, o1, o3, o4) take `max_completion_tokens`
 *   and refuse `max_tokens`; a gateway that only knows `max_tokens` refuses the
 *   other. The request is sent the way the family wants and asked once more
 *   the other way on the 400 that names the field.
 * - A tool pinned by name (`tool_choice: {type: "function", ...}`) is refused
 *   by servers that only know the string forms; asked once more with
 *   `"required"`, which keeps the call a tool call.
 * - A streamed answer's token counts come only when `stream_options` asks for
 *   them, which every client here does; a server that does not know the field
 *   is asked once more without it.
 * - Cerebras's gpt-oss takes `tools` or `response_format`, not both: the
 *   tools stay and the shape is asked for in words.
 * - Databricks takes 32 functions; Cortex takes tools and pictures only on its
 *   OpenAI and Claude models, so the others read them as words; LM Studio
 *   takes a JSON object only as a schema. A model or server that refuses tools
 *   outright is asked again without them, and one that refuses pictures is told
 *   there was one.
 * - A reasoning effort the model does not take (`xhigh`, or any at all), and a
 *   `temperature` or `top_p` a reasoning model fixes, are dropped (the effort
 *   is first lowered) on the 400 that names them.
 * - Some gateways answer a failure with a 200 whose body is an error envelope
 *   (`{"error": {...}}`), streamed or not. That is turned into the failure it
 *   is - 503 for an overload, 429 for a rate limit, 502 otherwise - so the
 *   router walks past it instead of handing the reader an empty answer.
 *
 * Every rewrite is pure (`sanitizeChatBody`, `retryBody`, `inBandStatus`) and
 * the fetch wrapper only composes them. Server-only by use, safe anywhere.
 */

export type Family =
    | "parallel-off"
    | "strict-messages"
    | "mistral"
    | "nameless-messages"
    | "reasoning-back"
    | "fixed-sampling"
    | "no-penalties"
    | "effort-high-only"
    | "tools-or-format"
    | "few-tools"
    | "tools-by-model";

/**
 * The providers whose requests differ, one row each, matched by the provider's
 * slug or the host it is called at. A provider in none of them is sent the
 * plain OpenAI shape.
 */
export const FAMILY_RULES: ReadonlyArray<{ match: RegExp; families: readonly Family[] }> = [
    { match: /nvidia/, families: ["parallel-off"] },
    { match: /(?:^|[.-])amd(?:$|[.-])|radeon/, families: ["parallel-off"] },
    { match: /mistral/, families: ["strict-messages", "mistral"] },
    // Groq answers 400 to `messages[].name` (console.groq.com/docs/openai).
    { match: /groq/, families: ["strict-messages", "nameless-messages"] },
    // Its gpt-oss models refuse `tools` together with `response_format`
    // (inference-docs.cerebras.ai/resources/openai).
    { match: /cerebras/, families: ["strict-messages", "tools-or-format"] },
    // With tools, DeepSeek answers 400 to an assistant turn that comes back
    // without its `reasoning_content` (api-docs.deepseek.com/guides/thinking_mode);
    // Moonshot asks for the same (platform.kimi.ai, thinking models).
    { match: /deepseek/, families: ["reasoning-back"] },
    { match: /moonshot/, families: ["reasoning-back", "fixed-sampling"] },
    // Databricks answers 400 to more than 32 functions (docs.databricks.com,
    // foundation model REST API reference).
    { match: /databricks/, families: ["few-tools"] },
    // Cortex takes tools and images only on its OpenAI and Claude models, and
    // answers an error on the others (docs.snowflake.com, Cortex REST API).
    { match: /snowflake/, families: ["tools-by-model"] },
    // Grok refuses both penalties on Chat Completions (docs.x.ai, reasoning).
    { match: /^xai$|(?:^|\.)x\.ai$/, families: ["no-penalties"] },
    // Cohere's compatible API reads `reasoning_effort` as `none` or `high`,
    // and does not take `parallel_tool_calls` (docs.cohere.com, compatibility).
    { match: /cohere/, families: ["effort-high-only"] }
];

/** Keys a strict API reads on a message. */
const MESSAGE_KEYS: ReadonlySet<string> = new Set(["role", "content", "name", "tool_calls", "tool_call_id"]);
/** Mistral also reads `prefix` (an assistant message the answer continues). */
const MISTRAL_KEYS: ReadonlySet<string> = new Set([...MESSAGE_KEYS, "prefix"]);
/** The same for an API that refuses a message's `name`. */
const NAMELESS_KEYS: ReadonlySet<string> = new Set([...MESSAGE_KEYS].filter((key) => key !== "name"));

/** Keys of one tool call a strict API reads. */
const TOOL_CALL_KEYS: ReadonlySet<string> = new Set(["id", "type", "function", "index"]);

/** Longest stream head read while looking for an in-band error. */
const PEEK_BYTES = 64 * 1024;

/** The families a provider and the address it is called at belong to. Pure. */
export function familiesOf(provider: string, url: string): Set<Family> {
    const slug = provider.toLowerCase();
    let host = "";
    try {
        host = new URL(url).hostname.toLowerCase();
    } catch {
        host = "";
    }
    return new Set(
        FAMILY_RULES.filter((rule) => rule.match.test(slug) || rule.match.test(host)).flatMap((rule) => rule.families)
    );
}

/** Whether a model id is one of OpenAI's reasoning families, which take
 *  `max_completion_tokens`. Pure. */
export function isOpenAIReasoningModel(model: unknown): boolean {
    if (typeof model !== "string") return false;
    const name = model.toLowerCase().split("/").pop() ?? "";
    return /^(?:gpt-5|o1|o3|o4)(?:$|[-.:_])/.test(name);
}

type Body = Record<string, unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

function only(record: Record<string, unknown>, keys: ReadonlySet<string>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) if (keys.has(key)) out[key] = value;
    return out;
}

const FEW_TOOLS_MOST = 32;

const toolName = (tool: unknown): string =>
    isRecord(tool) && isRecord(tool.function) && typeof tool.function.name === "string" ? tool.function.name : "";

/** The first 32 tools, the ones the conversation already calls or the request
 *  pins kept ahead of the rest, each in its original place. */
function fewTools(body: Body): Body {
    const tools = body.tools;
    if (!Array.isArray(tools) || tools.length <= FEW_TOOLS_MOST) return body;
    const needed = new Set<string>([toolName(body.tool_choice)]);
    for (const message of Array.isArray(body.messages) ? body.messages : []) {
        if (isRecord(message) && Array.isArray(message.tool_calls))
            for (const call of message.tool_calls) needed.add(toolName(call));
    }
    const first = tools.filter((tool) => needed.has(toolName(tool)));
    const kept = new Set([...first, ...tools.filter((tool) => !first.includes(tool))].slice(0, FEW_TOOLS_MOST));
    return { ...body, tools: tools.filter((tool) => kept.has(tool)) };
}

/** What stands where a picture was, so the model says it cannot see it rather
 *  than answer as if there had been none. */
const UNREAD_PICTURE = "[an image this model cannot read]";

const isPicture = (part: unknown) => isRecord(part) && part.type === "image_url";

const hasPictures = (body: Body) =>
    Array.isArray(body.messages) &&
    body.messages.some(
        (message) =>
            isRecord(message) && Array.isArray(message.content) && message.content.some(isPicture)
    );

/** The conversation with its pictures named instead of sent. */
function withoutPictures(body: Body): Body {
    const messages = (body.messages as unknown[]).map((message) =>
        isRecord(message) && Array.isArray(message.content)
            ? {
                  ...message,
                  content: message.content
                      .map((part) =>
                          isPicture(part)
                              ? UNREAD_PICTURE
                              : isRecord(part) && typeof part.text === "string"
                                ? part.text
                                : ""
                      )
                      .filter(Boolean)
                      .join("\n")
              }
            : message
    );
    return { ...body, messages };
}

/** A conversation as a model that takes no tools reads it: calls and results
 *  become words, so nothing said is lost, and so do pictures unless the model
 *  reads them. The same object when there is nothing of the kind. */
function wordsOnly(body: Body, pictures = false): Body {
    const text = (content: unknown): string =>
        typeof content === "string"
            ? content
            : Array.isArray(content)
              ? content
                    .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : UNREAD_PICTURE))
                    .join("\n")
              : "";
    let changed = body.tools !== undefined || body.tool_choice !== undefined;
    const messages = (Array.isArray(body.messages) ? body.messages : []).map((message) => {
        if (!isRecord(message)) return message;
        const parts = !pictures && Array.isArray(message.content);
        if (message.role !== "tool" && !Array.isArray(message.tool_calls) && !parts) return message;
        changed = true;
        if (message.role === "tool") return { role: "user", content: `[tool result]\n${text(message.content)}` };
        const { tool_calls: calls, ...rest } = message;
        const said = Array.isArray(calls) ? calls.map((call) => `[called ${toolName(call)}]`) : [];
        if (pictures && !said.length) return message;
        return { ...rest, content: [text(message.content), ...said].filter(Boolean).join("\n") };
    });
    if (!changed) return body;
    const out: Body = { ...body, messages };
    delete out.tools;
    delete out.tool_choice;
    delete out.parallel_tool_calls;
    return out;
}

/**
 * The same request with one of `tools` and `response_format`. A call that may
 * use a tool keeps the tools and is asked for the shape in words; one that may
 * not keeps the format.
 */
function toolsOrFormat(body: Body): Body {
    if (!Array.isArray(body.tools) || body.tools.length === 0 || !isRecord(body.response_format)) return body;
    const out = { ...body };
    if (body.tool_choice === "none") {
        delete out.tools;
        delete out.tool_choice;
        delete out.parallel_tool_calls;
        return out;
    }
    delete out.response_format;
    const format = body.response_format;
    const schema = isRecord(format.json_schema) ? format.json_schema.schema : undefined;
    const asked =
        "When you answer without calling a tool, answer with one JSON value and nothing else" +
        (schema ? `, matching this JSON schema: ${JSON.stringify(schema)}` : ".");
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const first: unknown = messages[0];
    out.messages =
        isRecord(first) && first.role === "system" && typeof first.content === "string"
            ? [{ ...first, content: `${first.content}\n\n${asked}` }, ...messages.slice(1)]
            : [{ role: "system", content: asked }, ...messages];
    return out;
}

/** A Chat Completions body as its provider family wants it. Pure: a new
 *  object when anything changed, the same one otherwise. */
export function sanitizeChatBody(body: Body, families: ReadonlySet<Family>): Body {
    let out = body;
    const edit = () => (out === body ? (out = { ...body }) : out);
    if (families.has("parallel-off") && Array.isArray(body.tools) && body.tools.length > 0 && body.parallel_tool_calls !== false) {
        edit().parallel_tool_calls = false;
    }
    if (families.has("strict-messages") && Array.isArray(body.messages)) {
        const keys = families.has("mistral")
            ? MISTRAL_KEYS
            : families.has("nameless-messages")
              ? NAMELESS_KEYS
              : MESSAGE_KEYS;
        let changed = false;
        const messages = body.messages.map((message) => {
            if (!isRecord(message)) return message;
            let next = only(message, keys);
            if (Array.isArray(next.tool_calls)) {
                next = { ...next, tool_calls: next.tool_calls.map((call) => (isRecord(call) ? only(call, TOOL_CALL_KEYS) : call)) };
            }
            if (JSON.stringify(next) !== JSON.stringify(message)) changed = true;
            return next;
        });
        if (changed) edit().messages = messages;
    }
    if (families.has("reasoning-back") && Array.isArray(body.tools) && body.tools.length > 0) {
        const messages = (out.messages ?? []) as unknown[];
        const without = (message: unknown): message is Body =>
            isRecord(message) && message.role === "assistant" && typeof message.reasoning_content !== "string";
        // A turn another model wrote has no reasoning to give back; the field
        // still has to be there.
        if (messages.some(without)) {
            edit().messages = messages.map((message) =>
                without(message) ? { ...message, reasoning_content: "" } : message
            );
        }
    }
    // Kimi K2.5 and later fix their own sampling and say not to send it.
    if (families.has("fixed-sampling") && /kimi-k(?:2\.[5-9]|[3-9])/i.test(String(body.model))) {
        for (const key of ["temperature", "top_p"] as const) if (body[key] !== undefined) delete edit()[key];
    }
    if (families.has("no-penalties")) {
        for (const key of ["presence_penalty", "frequency_penalty"] as const) {
            if (body[key] !== undefined) delete edit()[key];
        }
    }
    if (families.has("effort-high-only")) {
        if (typeof body.reasoning_effort === "string" && !["none", "high"].includes(body.reasoning_effort)) {
            edit().reasoning_effort = "high";
        }
        if (body.parallel_tool_calls !== undefined) delete edit().parallel_tool_calls;
    }
    if (families.has("tools-or-format") && /gpt-oss/i.test(String(body.model))) {
        const next = toolsOrFormat(out);
        if (next !== out) out = next;
    }
    if (families.has("few-tools")) out = fewTools(out);
    if (families.has("tools-by-model") && !/claude|openai|gpt/i.test(String(body.model))) out = wordsOnly(out);
    if (isOpenAIReasoningModel(body.model) && body.max_tokens !== undefined && body.max_completion_tokens === undefined) {
        const next = edit();
        next.max_completion_tokens = body.max_tokens;
        delete next.max_tokens;
    }
    return out;
}

/** What a 400 asks to change, read from its text. */
export type RetryKind =
    | "use-max-completion-tokens"
    | "use-max-tokens"
    | "tool-choice-required"
    | "drop-stream-options"
    | "lower-effort"
    | "drop-effort"
    | "drop-temperature"
    | "drop-top-p"
    | "drop-stop"
    | "object-as-schema"
    | "words-only"
    | "drop-pictures";

/** How a refusal of a value, as against a complaint about something else that
 *  names the field, reads. */
const REFUSED =
    /unsupported|not supported|does not support|doesn't support|unrecognized|unknown|unexpected|extra|not permitted|not allowed|invalid|deprecated|only the default|must be/;

/** The change a refusal names, when the body can make it and this call has
 *  not made it yet. Pure. */
export function retryKind(status: number, text: string, body: Body, tried: ReadonlySet<RetryKind>): RetryKind | null {
    if (status !== 400 && status !== 422) return null;
    const said = text.toLowerCase();
    if (said.includes("max_tokens") && body.max_tokens !== undefined && !tried.has("use-max-completion-tokens")) {
        if (/unsupported|not supported|max_completion_tokens|unrecognized|unknown/.test(said)) return "use-max-completion-tokens";
    }
    if (
        said.includes("max_completion_tokens") &&
        body.max_completion_tokens !== undefined &&
        !tried.has("use-max-tokens") &&
        /unsupported|not supported|unrecognized|unknown|extra/.test(said)
    ) {
        return "use-max-tokens";
    }
    if (said.includes("tool_choice") && isRecord(body.tool_choice) && !tried.has("tool-choice-required")) {
        return "tool-choice-required";
    }
    if (said.includes("stream_options") && body.stream_options !== undefined && !tried.has("drop-stream-options")) {
        return "drop-stream-options";
    }
    // A model without tools (Ollama), or a server started without them
    // (vLLM, llama.cpp), still answers the conversation.
    if (
        /does not support tools|--enable-auto-tool-choice|requires --jinja/.test(said) &&
        body.tools !== undefined &&
        !tried.has("words-only")
    ) {
        return "words-only";
    }
    // LM Studio takes `json_schema` or `text`, never `json_object`.
    if (
        said.includes("response_format") &&
        said.includes("json_schema") &&
        isRecord(body.response_format) &&
        body.response_format.type === "json_object" &&
        !tried.has("object-as-schema")
    ) {
        return "object-as-schema";
    }
    // A text model behind a gateway or a deployment: OpenAI-style servers name
    // the field, OpenRouter the input, vLLM and Ollama the model.
    if (
        /image|vision|multimodal/.test(said) &&
        (REFUSED.test(said) || /not a multimodal|no endpoints found|missing data required/.test(said)) &&
        // A picture that is too big or broken is the sender's to know about.
        !/too large|size|dimension|decode|format|base64|download|fetch/.test(said) &&
        hasPictures(body) &&
        !tried.has("drop-pictures")
    ) {
        return "drop-pictures";
    }
    if (!REFUSED.test(said)) return null;
    if (/reasoning[ _.]?effort/.test(said) && body.reasoning_effort !== undefined) {
        if (body.reasoning_effort === "xhigh" && !tried.has("lower-effort")) return "lower-effort";
        if (!tried.has("drop-effort")) return "drop-effort";
    }
    if (said.includes("temperature") && body.temperature !== undefined && !tried.has("drop-temperature")) {
        return "drop-temperature";
    }
    if (said.includes("top_p") && body.top_p !== undefined && !tried.has("drop-top-p")) return "drop-top-p";
    // Grok's reasoning models refuse `stop` (docs.x.ai, reasoning).
    if (/\bstop\b/.test(said) && body.stop !== undefined && !tried.has("drop-stop")) return "drop-stop";
    return null;
}

/** The body with the change a refusal asked for. Pure. */
export function retryBody(body: Body, kind: RetryKind): Body {
    const out = { ...body };
    switch (kind) {
        case "use-max-completion-tokens":
            out.max_completion_tokens = out.max_tokens;
            delete out.max_tokens;
            break;
        case "use-max-tokens":
            out.max_tokens = out.max_completion_tokens;
            delete out.max_completion_tokens;
            break;
        case "tool-choice-required":
            out.tool_choice = "required";
            break;
        case "drop-stream-options":
            delete out.stream_options;
            break;
        case "lower-effort":
            out.reasoning_effort = "high";
            break;
        case "drop-effort":
            delete out.reasoning_effort;
            break;
        case "drop-temperature":
            delete out.temperature;
            break;
        case "drop-top-p":
            delete out.top_p;
            break;
        case "words-only":
            return wordsOnly(body, true);
        case "drop-pictures":
            return withoutPictures(body);
        case "object-as-schema":
            out.response_format = { type: "json_schema", json_schema: { name: "answer", schema: { type: "object" } } };
            break;
        case "drop-stop":
            delete out.stop;
            break;
    }
    return out;
}

/** The status an in-band error envelope stands for, or null when `value` is
 *  an answer. Pure. */
export function inBandStatus(value: unknown): number | null {
    if (!isRecord(value) || value.error === undefined || value.error === null) return null;
    // An answer that also carries an `error` field is still an answer.
    if (Array.isArray(value.choices) && value.choices.length > 0) return null;
    const error = value.error;
    const parts: string[] = [];
    if (typeof error === "string") parts.push(error);
    if (isRecord(error)) {
        for (const key of ["message", "type", "code", "status"]) {
            const entry = error[key];
            if (typeof entry === "string" || typeof entry === "number") parts.push(String(entry));
        }
    }
    const said = parts.join(" ").toLowerCase();
    if (/overload|capacity|unavailable|\b503\b|\b529\b|try again later|busy/.test(said)) return 503;
    if (/rate|\b429\b|too many|quota|throttl/.test(said)) return 429;
    return 502;
}

/** The failure an envelope becomes: its status and the provider's own words. */
function envelopeResponse(value: Record<string, unknown>, status: number): Response {
    const error = value.error;
    const message =
        typeof error === "string"
            ? error
            : isRecord(error) && typeof error.message === "string"
              ? error.message
              : "The provider answered with an error.";
    const type = isRecord(error) && typeof error.type === "string" ? error.type : status === 429 ? "rate_limit_error" : "api_error";
    return new Response(JSON.stringify({ error: { message: message.slice(0, 2_000), type } }), {
        status,
        headers: { "content-type": "application/json" }
    });
}

/** The first `data:` payload of an SSE head, once a whole line of it is in. */
function firstEvent(head: string): string | null {
    const complete = head.slice(0, head.lastIndexOf("\n") + 1);
    for (const line of complete.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.startsWith("data:")) return trimmed.slice(5).trim();
    }
    return null;
}

/**
 * A streamed 200 read until its first event: an error envelope there becomes
 * the failure it is, and anything else streams on whole, the bytes already
 * read first.
 */
async function checkedStream(response: Response): Promise<Response> {
    const body = response.body;
    if (!body) return response;
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    const decoder = new TextDecoder();
    let head = "";
    let bytes = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        bytes += value.byteLength;
        head += decoder.decode(value, { stream: true });
        const event = firstEvent(head);
        if (event !== null || bytes >= PEEK_BYTES) {
            if (event !== null && event !== "[DONE]") {
                try {
                    const parsed: unknown = JSON.parse(event);
                    const status = inBandStatus(parsed);
                    if (status !== null && isRecord(parsed)) {
                        await reader.cancel().catch(() => undefined);
                        return envelopeResponse(parsed, status);
                    }
                } catch {
                    // Not JSON: the provider's own client reads it.
                }
            }
            break;
        }
    }
    const replay = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk);
        },
        async pull(controller) {
            try {
                const { done, value } = await reader.read();
                if (done) controller.close();
                else controller.enqueue(value);
            } catch (error) {
                controller.error(error);
            }
        },
        cancel(reason) {
            return reader.cancel(reason);
        }
    });
    return new Response(replay, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** A JSON 200 read whole: an error envelope becomes the failure it is. */
async function checkedJson(response: Response): Promise<Response> {
    const text = await response.text();
    try {
        const parsed: unknown = JSON.parse(text);
        const status = inBandStatus(parsed);
        if (status !== null && isRecord(parsed)) return envelopeResponse(parsed, status);
    } catch {
        // Not JSON: the provider's own client reports it.
    }
    return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
}

function urlOf(input: RequestInfo | URL): string {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.href;
    return input.url;
}

/** The shaping fetch, with the fetch it sends through (undefined: the
 *  runtime's own), so a caller can tell a guarded one from the default. */
export type ShapedFetch = typeof fetch & { base?: typeof fetch };

/** Most retries one call makes for refusals that name a field. */
const RETRIES_MOST = 4;

/**
 * `base` (or the global fetch) with every Chat Completions request shaped for
 * `provider`'s family, one retry per field a 400 names, and in-band errors
 * turned into failures. Anything that is not a JSON POST to
 * `/chat/completions` passes through untouched.
 */
export function providerRequestFetch(provider: string, base?: typeof fetch): ShapedFetch {
    const send: typeof fetch = base ?? ((input, init) => fetch(input, init));
    const shaped = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = urlOf(input);
        if (!/\/chat\/completions(?:\?|$)/.test(url) || typeof init?.body !== "string" || (init.method ?? "GET").toUpperCase() !== "POST") {
            return send(input, init);
        }
        let body: Body;
        try {
            const parsed: unknown = JSON.parse(init.body);
            if (!isRecord(parsed)) return send(input, init);
            body = parsed;
        } catch {
            return send(input, init);
        }
        body = sanitizeChatBody(body, familiesOf(provider, url));
        const tried = new Set<RetryKind>();
        for (let attempt = 0; ; attempt++) {
            const response = await send(input, { ...init, body: JSON.stringify(body) });
            if (!response.ok) {
                if (attempt >= RETRIES_MOST || (response.status !== 400 && response.status !== 422)) return response;
                const text = await response.clone().text().catch(() => "");
                const kind = retryKind(response.status, text, body, tried);
                if (!kind) return response;
                tried.add(kind);
                body = retryBody(body, kind);
                await response.body?.cancel().catch(() => undefined);
                continue;
            }
            const type = response.headers.get("content-type") ?? "";
            if (type.includes("text/event-stream")) return checkedStream(response);
            if (type.includes("json")) return checkedJson(response);
            return response;
        }
    }) as ShapedFetch;
    shaped.base = base;
    return shaped;
}

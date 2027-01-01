/**
 * Every provider Polar calls, played by rule and strict: each wire answers 400,
 * in that provider's words, to what the provider itself refuses.
 *
 * Calls arrive from redirect.mjs as `/_to/<host>/<path>`. A fixture key reads
 * `e2e-key--<provider>--x`, so a key reaching the wrong provider's call is
 * visible in the answer. The script is the newest `SCN-...` word in the request:
 *
 *   SCN-ANSWER  "ACK <provider>"
 *   SCN-TOOL    calls `get_weather`, then answers once the result (RESULT-7c) is back
 *   SCN-IMAGE   "ACK <provider> image" when the picture arrived, else a 400
 *   SCN-401 / SCN-429 / SCN-529   those failures, 429 with its wait
 *   SCN-CUT     half an answer, then the connection is dropped
 *
 * GET /_e2e/refusals lists every 400 the strict rules gave.
 *
 * Fixture only. Reads E2E_PROVIDER_STUB_PORT (4020) and E2E_STUB_LOG.
 */

import { speechAnswer } from "./speech.mjs";
import { nightAnswer } from "./gemini-night.mjs";
import { edits, imageAnswer } from "./images.mjs";
import { crc32 } from "node:zlib";
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";

const PORT = Number(process.env.E2E_PROVIDER_STUB_PORT ?? 4020);
const LOG = process.env.E2E_STUB_LOG ?? "";
const refusals = [];
const USAGE = { prompt: 11, completion: 7 };
const ARGS = JSON.stringify({ city: "Oslo" });
const PIXEL = "iVBORw0KGgo";

class Refused extends Error {}
const refuse = (words) => {
    throw new Refused(words);
};

const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
};
/** SAP's orchestration request, read as the chat request it carries. */
function fromOrchestration(body) {
    const templating = body.config?.modules?.prompt_templating ?? refuse("config.modules.prompt_templating is required");
    const { template, tools, response_format } = templating.prompt ?? {};
    const params = templating.model?.params ?? {};
    return {
        ...params,
        model: templating.model?.name,
        messages: template ?? refuse("prompt.template is required"),
        tools,
        response_format,
        stream: Boolean(body.config.stream?.enabled)
    };
}

const open = (res, type = "text/event-stream") => res.writeHead(200, { "content-type": type, "cache-control": "no-cache" });
const sse = (res, data, event) =>
    res.write(`${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
const pieces = (text) => [text.slice(0, 3), text.slice(3)];

/** The error body each wire's provider answers with. */
function errorBody(wire, status, words) {
    const type = { 400: "invalid_request_error", 401: "authentication_error", 429: "rate_limit_error", 529: "overloaded_error" }[status];
    if (wire === "anthropic") return { type: "error", error: { type, message: words } };
    if (wire === "gemini") {
        const named = { 401: "UNAUTHENTICATED", 429: "RESOURCE_EXHAUSTED", 529: "UNAVAILABLE" }[status] ?? "INVALID_ARGUMENT";
        // Google puts the wait in the body, not in a header.
        const details = status === 429 ? [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "120s" }] : [];
        return { error: { code: status, message: words, status: named, details } };
    }
    if (wire === "bedrock") return { message: words };
    return { error: { message: words, type, code: null } };
}

function wireOf(path) {
    if (/\/converse(-stream)?$/.test(path)) return "bedrock";
    if (/:(stream)?[gG]enerateContent$/.test(path)) return "gemini";
    if (/publishers\/anthropic\/.*[rR]awPredict$/.test(path)) return "anthropic";
    if (/publishers\/mistralai\/.*[rR]awPredict$/.test(path)) return "chat";
    if (path.endsWith("/chat/completions") || path.endsWith("/text/chat") || path.endsWith("/text/chat_stream")) return "chat";
    if (path.endsWith("/responses")) return "responses";
    if (path.endsWith("/messages")) return "anthropic";
    return null;
}

const PLAIN_ID = /^[a-zA-Z0-9_-]{1,40}$/;

/** What each provider refuses, checked before it answers. */
function strict(wire, host, body) {
    // The ChatGPT plan's Codex backend.
    if (host === "chatgpt.com") {
        if (body.stream !== true) refuse("Stream must be set to true");
        if (body.store !== false) refuse("Store must be set to false");
        if (typeof body.instructions !== "string" || !body.instructions) refuse("Instructions are required");
        for (const field of ["max_output_tokens", "temperature", "top_p", "metadata", "truncation"])
            if (body[field] !== undefined) refuse(`Unsupported parameter: ${field}`);
        if (body.input?.some((item) => item.role === "system")) refuse("System messages are not allowed");
    }
    // A model on Ollama without tools, and LM Studio's response formats.
    if (host === "ollama.e2e" && body.tools?.length)
        refuse("registry.ollama.ai/library/e2e-chat:latest does not support tools");
    if (host === "lmstudio.e2e" && body.response_format && !["json_schema", "text"].includes(body.response_format.type))
        refuse("'response_format.type' must be 'json_schema' or 'text'");
    if (wire === "chat") {
        const messages = body.messages ?? refuse("'messages' is required");
        const mistral = host === "api.mistral.ai";
        const closed = mistral || /groq|cerebras/.test(host);
        const called = new Set();
        const groq = host === "api.groq.com";
        const thinks = /deepseek|moonshot/.test(host) && body.tools?.length > 0;
        if (host === "api.x.ai" && (body.presence_penalty !== undefined || body.frequency_penalty !== undefined))
            refuse("Argument not supported on this model: presencePenalty");
        if (/cohere/.test(host)) {
            if (body.parallel_tool_calls !== undefined) refuse("unknown field: parameter 'parallel_tool_calls'");
            if (body.reasoning_effort !== undefined && !["none", "high"].includes(body.reasoning_effort))
                refuse("invalid reasoning_effort: only 'none' and 'high' are supported");
        }
        if (host === "api.cerebras.ai" && /gpt-oss/.test(body.model) && body.tools?.length && body.response_format)
            refuse('"tools" is incompatible with "response_format"');
        if (host.endsWith(".cloud.databricks.com") && (body.tools?.length ?? 0) > 32)
            refuse("a max of 32 functions are supported");
        if (host.endsWith(".snowflakecomputing.com")) {
            if (body.max_tokens !== undefined) refuse("max_tokens is deprecated");
            if (body.store !== undefined || body.service_tier !== undefined) refuse("unsupported field");
            const parts = messages.some((message) => Array.isArray(message.content));
            if (!/claude|openai|gpt/i.test(body.model) && (body.tools?.length || parts))
                refuse("tool calling is not supported for this model");
        }
        for (const message of messages) {
            if (groq && "name" in message) refuse("property 'name' is unsupported");
            if (thinks && message.role === "assistant" && typeof message.reasoning_content !== "string")
                refuse("The reasoning_content in the thinking mode must be passed back to the API.");
            if (closed && ("reasoning_content" in message || "reasoning" in message))
                refuse("property 'reasoning_content' is unsupported");
            for (const call of message.tool_calls ?? []) {
                if (mistral && !/^[a-zA-Z0-9]{9}$/.test(call.id))
                    refuse(`Tool call id was ${call.id} but must be a-z, A-Z, 0-9, with a length of 9.`);
                if (!PLAIN_ID.test(call.id)) refuse(`Invalid 'tool_call_id': string too long or malformed`);
                called.add(call.id);
            }
            if (message.role === "tool" && !called.delete(message.tool_call_id))
                refuse("messages with role 'tool' must be a response to a preceding message with 'tool_calls'");
        }
        if (called.size > 0) refuse("An assistant message with 'tool_calls' must be followed by tool messages");
        if (mistral && body.stream_options) refuse("Extra inputs are not permitted: stream_options");
    }
    if (wire === "anthropic") {
        if (!body.max_tokens) refuse("max_tokens: Field required");
        for (const message of body.messages ?? []) {
            if (message.role === "system") refuse("messages: Unexpected role \"system\"");
            for (const part of Array.isArray(message.content) ? message.content : []) {
                const id = part.id ?? part.tool_use_id;
                if (id && !/^[a-zA-Z0-9_-]+$/.test(id)) refuse("tool_use.id: String should match pattern '^[a-zA-Z0-9_-]+$'");
                if (part.type === "text" && part.text === "") refuse("messages: text content blocks must be non-empty");
            }
        }
    }
    if (wire === "responses") {
        for (const item of Array.isArray(body.input) ? body.input : []) {
            if (item.type === "item_reference") refuse(`Item with id '${item.id}' not found.`);
            if (item.call_id && item.call_id.length > 64) refuse("Invalid 'input.call_id': string too long");
        }
    }
    if (wire === "gemini") {
        for (const content of body.contents ?? refuse("contents is not specified")) {
            if (!["user", "model", "function"].includes(content.role)) refuse(`Please use a valid role: user, model.`);
        }
    }
    if (wire === "bedrock") {
        for (const message of body.messages ?? refuse("messages is required")) {
            for (const part of message.content) {
                const id = part.toolUse?.toolUseId ?? part.toolResult?.toolUseId;
                if (id && !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) refuse("toolUseId failed to satisfy constraint");
            }
        }
    }
}

const chatUsage = { prompt_tokens: USAGE.prompt, completion_tokens: USAGE.completion, total_tokens: USAGE.prompt + USAGE.completion };

function chat(res, body, plan) {
    const call = plan.tool ? { id: plan.tool, type: "function", function: { name: "get_weather", arguments: ARGS } } : null;
    const base = { id: "chatcmpl-e2e", created: 1, model: body.model ?? "e2e" };
    // SAP wraps the answer, and each piece of it, in `final_result`.
    const wrap = (value) => (plan.orchestration ? { request_id: "e2e", final_result: value } : value);
    if (!plan.stream) {
        const message = call ? { role: "assistant", content: null, tool_calls: [call] } : { role: "assistant", content: plan.text };
        return json(res, 200, wrap({
            ...base,
            object: "chat.completion",
            choices: [{ index: 0, message, finish_reason: call ? "tool_calls" : "stop" }],
            usage: chatUsage
        }));
    }
    open(res);
    const chunk = (delta, finish = null) =>
        wrap({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] });
    sse(res, chunk({ role: "assistant", content: "" }));
    if (call) {
        // The arguments in pieces, as every provider streams them.
        const [head, tail] = pieces(ARGS);
        sse(res, chunk({ tool_calls: [{ index: 0, ...call, function: { name: "get_weather", arguments: head } }] }));
        sse(res, chunk({ tool_calls: [{ index: 0, function: { arguments: tail } }] }));
    } else {
        sse(res, chunk({ content: pieces(plan.text)[0] }));
        if (plan.cut) return res.destroy();
        sse(res, chunk({ content: pieces(plan.text)[1] }));
    }
    // Mistral sends usage with the last chunk unasked; the rest only when asked.
    const asked = body.stream_options?.include_usage || plan.host === "api.mistral.ai";
    const last = { ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" }] };
    sse(res, wrap({ ...last, ...(asked ? { usage: chatUsage } : {}) }));
    sse(res, "[DONE]");
    res.end();
}

function anthropic(res, body, plan) {
    const head = { id: "msg_e2e", type: "message", role: "assistant", model: body.model ?? "e2e", stop_sequence: null };
    const stop = plan.tool ? "tool_use" : "end_turn";
    const usage = { input_tokens: USAGE.prompt, output_tokens: USAGE.completion };
    const block = plan.tool
        ? { type: "tool_use", id: plan.tool, name: "get_weather", input: JSON.parse(ARGS) }
        : { type: "text", text: plan.text };
    if (!plan.stream) return json(res, 200, { ...head, content: [block], stop_reason: stop, usage });
    open(res);
    const send = (data) => sse(res, data, data.type);
    send({ type: "message_start", message: { ...head, content: [], stop_reason: null, usage } });
    send({ type: "content_block_start", index: 0, content_block: plan.tool ? { ...block, input: {} } : { type: "text", text: "" } });
    const [first, second] = pieces(plan.tool ? ARGS : plan.text);
    const delta = (part) =>
        send({
            type: "content_block_delta",
            index: 0,
            delta: plan.tool ? { type: "input_json_delta", partial_json: part } : { type: "text_delta", text: part }
        });
    delta(first);
    if (plan.cut) return res.destroy();
    delta(second);
    send({ type: "content_block_stop", index: 0 });
    send({ type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: USAGE.completion } });
    send({ type: "message_stop" });
    res.end();
}

function responses(res, body, plan) {
    const usage = {
        input_tokens: USAGE.prompt,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: USAGE.completion,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: USAGE.prompt + USAGE.completion
    };
    const base = { id: "resp_e2e", object: "response", created_at: 1, model: body.model ?? "e2e" };
    const item = plan.tool
        ? { id: "fc_e2e", type: "function_call", status: "completed", call_id: plan.tool, name: "get_weather", arguments: ARGS }
        : {
              id: "msg_e2e",
              type: "message",
              status: "completed",
              role: "assistant",
              content: [{ type: "output_text", text: plan.text, annotations: [] }]
          };
    if (!plan.stream) return json(res, 200, { ...base, status: "completed", output: [item], usage });
    open(res);
    const send = (data) => sse(res, data, data.type);
    send({ type: "response.created", response: { ...base, status: "in_progress", output: [] } });
    send({
        type: "response.output_item.added",
        output_index: 0,
        item: plan.tool ? { ...item, status: "in_progress", arguments: "" } : { ...item, status: "in_progress", content: [] }
    });
    const [first, second] = pieces(plan.tool ? ARGS : plan.text);
    const delta = (part) =>
        send({
            type: plan.tool ? "response.function_call_arguments.delta" : "response.output_text.delta",
            item_id: item.id,
            output_index: 0,
            content_index: 0,
            delta: part
        });
    delta(first);
    if (plan.cut) return res.destroy();
    delta(second);
    send({ type: "response.output_item.done", output_index: 0, item });
    send({ type: "response.completed", response: { ...base, status: "completed", output: [item], usage } });
    res.end();
}

/** One whole part as the answer, streamed or not as the path asks. */
function geminiPart(res, part, path) {
    const usageMetadata = { promptTokenCount: USAGE.prompt, candidatesTokenCount: USAGE.completion, totalTokenCount: USAGE.prompt + USAGE.completion };
    const answer = { candidates: [{ index: 0, content: { role: "model", parts: [part] }, finishReason: "STOP" }], usageMetadata };
    if (!path.endsWith(":streamGenerateContent")) return json(res, 200, answer);
    open(res);
    sse(res, answer);
    res.end();
}

function gemini(res, plan, path) {
    const usageMetadata = { promptTokenCount: USAGE.prompt, candidatesTokenCount: USAGE.completion, totalTokenCount: USAGE.prompt + USAGE.completion };
    const candidate = (part, finishReason) => ({
        candidates: [{ index: 0, content: { role: "model", parts: [part] }, ...(finishReason ? { finishReason } : {}) }],
        ...(finishReason ? { usageMetadata } : {})
    });
    const whole = plan.tool ? { functionCall: { name: "get_weather", args: JSON.parse(ARGS) } } : { text: plan.text };
    if (!path.endsWith(":streamGenerateContent")) return json(res, 200, candidate(whole, "STOP"));
    open(res);
    if (plan.tool) sse(res, candidate(whole, "STOP"));
    else {
        sse(res, candidate({ text: pieces(plan.text)[0] }));
        if (plan.cut) return res.destroy();
        sse(res, candidate({ text: pieces(plan.text)[1] }, "STOP"));
    }
    res.end();
}

/** One message of the AWS event stream: lengths, headers, payload, two CRCs. */
function frame(event, payload) {
    const headers = Buffer.concat(
        [
            [":event-type", event],
            [":content-type", "application/json"],
            [":message-type", "event"]
        ].map(([name, value]) => {
            const length = Buffer.alloc(2);
            length.writeUInt16BE(value.length);
            return Buffer.concat([Buffer.from([name.length]), Buffer.from(name), Buffer.from([7]), length, Buffer.from(value)]);
        })
    );
    const data = Buffer.from(JSON.stringify(payload));
    const prelude = Buffer.alloc(12);
    prelude.writeUInt32BE(16 + headers.length + data.length, 0);
    prelude.writeUInt32BE(headers.length, 4);
    prelude.writeUInt32BE(crc32(prelude.subarray(0, 8)), 8);
    const message = Buffer.concat([prelude, headers, data]);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(message));
    return Buffer.concat([message, check]);
}

function bedrock(res, plan, path) {
    const usage = { inputTokens: USAGE.prompt, outputTokens: USAGE.completion, totalTokens: USAGE.prompt + USAGE.completion };
    const stopReason = plan.tool ? "tool_use" : "end_turn";
    const block = plan.tool ? { toolUse: { toolUseId: plan.tool, name: "get_weather", input: JSON.parse(ARGS) } } : { text: plan.text };
    if (!path.endsWith("/converse-stream"))
        return json(res, 200, { output: { message: { role: "assistant", content: [block] } }, stopReason, usage, metrics: { latencyMs: 1 } });
    open(res, "application/vnd.amazon.eventstream");
    const send = (event, payload) => res.write(frame(event, payload));
    send("messageStart", { role: "assistant" });
    if (plan.tool) send("contentBlockStart", { contentBlockIndex: 0, start: { toolUse: { toolUseId: plan.tool, name: "get_weather" } } });
    const [first, second] = pieces(plan.tool ? ARGS : plan.text);
    const delta = (part) => send("contentBlockDelta", { contentBlockIndex: 0, delta: plan.tool ? { toolUse: { input: part } } : { text: part } });
    delta(first);
    if (plan.cut) return res.destroy();
    delta(second);
    send("contentBlockStop", { contentBlockIndex: 0 });
    send("messageStop", { stopReason });
    send("metadata", { usage, metrics: { latencyMs: 1 } });
    res.end();
}

/** The sign-in hosts that trade a stored credential for a token. */
const TOKEN_HOSTS = { "oauth2.googleapis.com": "google-vertex", "iam.cloud.ibm.com": "watsonx" };

/** How each provider says how long to wait after a 429, two minutes in all. */
function waitHeaders(wire, host) {
    if (wire === "gemini") return {};
    if (wire === "bedrock") return { "retry-after": "120", "x-amzn-errortype": "ThrottlingException" };
    if (host === "api.openai.com") return { "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "2m0s" };
    // OpenRouter: the reset as milliseconds since the epoch.
    if (host === "openrouter.ai") return { "x-ratelimit-reset": String(Date.now() + 120_000) };
    if (host.endsWith(".openai.azure.com")) return { "retry-after-ms": "120000" };
    return { "retry-after": "120" };
}

const WEATHER_SCHEMA_MARK = "verdict_e2e";

/** Which provider's fixture key a request carries. */
function keyOf(req) {
    const held = [req.headers.authorization, req.headers["x-api-key"], req.headers["api-key"], req.headers["x-goog-api-key"]].join(" ");
    return /e2e-key--([a-z0-9-]+)--x/.exec(held)?.[1] ?? "none";
}

createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://stub");
    let wire = "chat";
    try {
        if (url.pathname === "/_e2e/refusals") return json(res, 200, refusals);
        if (url.pathname === "/_e2e/edits") return json(res, 200, edits);
        // A tool in a session machine calls this address itself, with no `_to`:
        // only Gemini CLI does.
        const [, host = "generativelanguage.googleapis.com", path = url.pathname] =
            /^\/_to\/([^/]+)(\/.*)?$/.exec(url.pathname) ?? [];
        const chunks = [];
        for await (const piece of req) chunks.push(piece);
        const sent = Buffer.concat(chunks);
        const raw = sent.toString("utf8");
        if (LOG) appendFileSync(LOG, `${JSON.stringify({ at: Date.now(), method: req.method, host, path, key: keyOf(req), body: raw.slice(0, 20_000) })}\n`);
        if (TOKEN_HOSTS[host]) return json(res, 200, { access_token: `e2e-key--${TOKEN_HOSTS[host]}--x`, expires_in: 3600, token_type: "Bearer" });
        // SAP AI Core: the token, then the running orchestration deployment.
        if (host.endsWith(".hana.ondemand.com") && path === "/oauth/token")
            return json(res, 200, { access_token: "e2e-key--sap-ai-core--x", expires_in: 3600 });
        if (req.method === "GET" && path.endsWith("/lm/deployments")) return json(res, 200, { resources: [{ id: "de2e" }] });
        if (req.method === "GET" && host === "api.githubcopilot.com" && path === "/models")
            return json(res, 200, {
                data: [{ id: "e2e-chat", model_picker_enabled: true, capabilities: { type: "chat", limits: { max_context_window_tokens: 128_000, max_prompt_tokens: 120_000, max_output_tokens: 8_000 }, supports: { tool_calls: true, vision: true } } }]
            });
        // GitLab's gateway token, asked for with the login's access token.
        if (host === "gitlab.com" && path === "/api/v4/ai/third_party_agents/direct_access")
            return json(res, 200, { token: "e2e-key--gitlab--x", headers: { "x-gitlab-instance-id": "e2e" } });
        if (req.method === "POST" && host === "api.openai.com") {
            const made = await imageAnswer(path, req.headers["content-type"] ?? "", sent, refuse);
            if (made) return json(res, 200, made);
        }
        if (req.method === "POST" && host === "api.groq.com") {
            const made = await speechAnswer(path, req.headers["content-type"] ?? "", sent, refuse);
            if (made?.json) return json(res, 200, made.json);
            if (made) return res.writeHead(200, { "content-type": "audio/wav" }).end(made.audio);
        }
        const orchestration = path.endsWith("/v2/completion") && path.includes("/inference/deployments/");
        wire = req.method === "POST" ? (orchestration ? "chat" : wireOf(decodeURIComponent(path))) : null;
        if (!wire) return json(res, 404, { error: { message: `The stub does not serve ${req.method} ${host}${path}` } });
        const body = orchestration ? fromOrchestration(JSON.parse(raw)) : JSON.parse(raw);
        const provider = keyOf(req);
        const script = [...raw.matchAll(/SCN-([A-Z0-9]+)/g)].at(-1)?.[1] ?? "ANSWER";
        if (script === "401") return json(res, 401, errorBody(wire, 401, "Incorrect API key provided"));
        if (script === "429") return json(res, 429, errorBody(wire, 429, "Rate limit reached"), waitHeaders(wire, host));
        if (script === "529") return json(res, 529, errorBody(wire, 529, "Overloaded"), { "retry-after": "120" });
        strict(wire, host, body);
        // Copilot reads a picture only on a request that declares one.
        if (host === "api.githubcopilot.com" && raw.includes(PIXEL) && req.headers["copilot-vision-request"] !== "true")
            refuse("missing required Copilot-Vision-Request header for vision requests");
        if (script === "IMAGE" && !raw.includes(PIXEL)) refuse("the image did not arrive");
        // Structured output is only answered when the schema arrived.
        if (script === "SCHEMA" && !raw.includes(WEATHER_SCHEMA_MARK)) refuse("the response schema did not arrive");
        // Gemini CLI left alone with a task: the night scripts of the model stub.
        if (wire === "gemini" && raw.includes("NIGHT-")) {
            const { status, part } = await nightAnswer(body);
            if (status === 429) {
                const wait = { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "2s" };
                const error = { code: 429, message: "Scripted night failure", status: "RESOURCE_EXHAUSTED", details: [wait] };
                return json(res, 429, { error });
            }
            if (status) return json(res, status, { error: { code: status, message: "Scripted night failure", status: "INTERNAL" } });
            return geminiPart(res, part, path);
        }
        const called = script === "TOOL" && !raw.includes("RESULT-7c");
        const plan = {
            host,
            stream: Boolean(body.stream) || /(converse-stream|:streamGenerateContent|chat_stream)$/.test(path),
            // An id no other provider takes as it stands, as some models write them.
            tool: called ? (host === "api.mistral.ai" ? "AbCd12345" : wire === "chat" && host !== "cloud.gitlab.com" ? "functions.get_weather:0" : "call_e2e_0") : null,
            text:
                script === "SCHEMA"
                    ? JSON.stringify({ [WEATHER_SCHEMA_MARK]: provider })
                    : `ACK ${provider}${script === "IMAGE" ? " image" : script === "TOOL" ? " tool" : ""}`,
            cut: script === "CUT"
        };
        if (wire === "bedrock") return bedrock(res, plan, path);
        if (wire === "gemini") return gemini(res, plan, path);
        if (wire === "anthropic") return anthropic(res, { ...body, model: body.model }, { ...plan, stream: plan.stream || path.endsWith("streamRawPredict") });
        if (wire === "responses") return responses(res, body, plan);
        return chat(res, body, { ...plan, orchestration });
    } catch (caught) {
        if (caught instanceof Refused) {
            refusals.push({ at: Date.now(), path: url.pathname, message: caught.message });
            return json(res, 400, errorBody(wire, 400, caught.message));
        }
        console.error("providers stub:", caught);
        if (!res.headersSent) return json(res, 500, { error: { message: "stub failure" } });
        res.destroy();
    }
}).listen(PORT, "0.0.0.0", () => console.log(`The providers stub listens on ${PORT}.`));

/**
 * A deterministic model for the Polar Code browser test: an OpenAI-compatible
 * (`/v1/chat/completions` and Codex's `/v1/responses`) and Anthropic-compatible (`/v1/messages`) endpoint
 * that answers by rule instead of by model, and records every request it gets.
 *
 * The agent in the session is pointed at it through its normal provider
 * settings (an instance key with this address as its endpoint), so the prompt
 * the person typed reaches this process exactly as the product sends it, and
 * the test can compare it byte for byte.
 *
 * What it answers, by the newest user text in the request:
 * Only a request that offers tools (the agent's own turn) gets the two scripts
 * below; anything else is acknowledged.
 *   E2E-SLOW   streams one word every 400 ms for two minutes, so a turn can be
 *              interrupted while it runs; the moment the client hangs up is
 *              recorded as an abort.
 *   E2E-TOOLS  calls the agent's bash, read and edit tools in turn (by the
 *              names and schemas the request offers), then says E2E-TOOLS-DONE.
 *   TOUR-...   the scripts of the screen tour (test/e2e/polar-tour), below
 *              (`tourPlan`): thinking, a chart tool call, a slow answer, a
 *              refused request, and a 429 for whichever key asks first.
 *              TOUR-BOARD calls a connector's tool (`POST /mcp`) whose answer is a
 *              page of its own.
 *   NIGHT-...  the night test's scripts (`nightPlan`): the agent's turn of a task
 *              left to finish on its own, with a 500 and a 429 on the way, and
 *              the goal judge's answers (not met once, then met).
 *   REVIEW-... a review run's turn (review.e2e.ts, `reviewPlan`): OK checks the
 *              pull request out and posts one finding, SLOW does the same once
 *              `POST /_e2e/release` is sent, ERR refuses, NOISE answers words.
 *              ANSWER-ME-<id> replies to that review comment, and an autofix
 *              request fixes the finding and pushes.
 *   D8-WRITE   writes two files and commits nothing, so the person does.
 *   anything   "E2E-ACK <marker> <sha256 prefix> len=<bytes>" of that text, the
 *              marker being its first E2E-... word, so the test can tell which
 *              prompt an answer on the screen belongs to.
 *
 * GET /_e2e/requests, /_e2e/aborts and /_e2e/streaming are the record the test
 * reads: every request, every reply the client hung up on, and the slow replies
 * still streaming with how many words each has sent.
 *
 * Fixture only. Reads E2E_STUB_PORT (4010) and E2E_STUB_LOG (a JSONL file).
 *
 *   node apps/web/test/e2e/polar-code/stub/model-stub.mjs
 */

import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";

const PORT = Number(process.env.E2E_STUB_PORT ?? 4010);
const LOG = process.env.E2E_STUB_LOG ?? "";
const MODEL = "e2e-model";

/** @type {{ at: number, path: string, body: unknown }[]} */
const requests = [];
/** @type {{ at: number, path: string, tag: string }[]} */
const aborts = [];
/** @type {Map<number, { id: number, at: number, tag: string, words: number }>} */
const streaming = new Map();
let nextStream = 0;

function record(path, body, key) {
    const entry = { at: Date.now(), path, key, body };
    requests.push(entry);
    if (LOG) appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
}

/** Every text a message carries, in either API's shape. */
function textOf(content) {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
        .map((part) => (part && typeof part === "object" && typeof part.text === "string" ? part.text : ""))
        .join("");
}

/** The newest message a person (not a tool result) wrote. */
function lastUserText(messages) {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (message?.role !== "user") continue;
        // A tool result comes back as a user message, sometimes with a note
        // beside it; it is not something the person wrote.
        if (Array.isArray(message.content) && message.content.some((part) => part?.type === "tool_result")) continue;
        const text = textOf(message.content);
        if (text) return text;
    }
    return "";
}

/** How many tool results came back since the newest user text. */
function toolResultsSinceUser(messages) {
    let count = 0;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (message?.role === "tool") count += 1;
        else if (message?.role === "user") {
            const results = Array.isArray(message.content)
                ? message.content.filter((part) => part?.type === "tool_result").length
                : 0;
            if (results === 0 && textOf(message.content)) break;
            count += results;
        }
    }
    return count;
}

/** The tools on offer as { name, properties, required }, in either API's shape. */
function toolsOf(body) {
    const list = Array.isArray(body.tools) ? body.tools : [];
    return list
        .map((tool) => {
            const fn = tool.function ?? tool;
            const schema = fn.parameters ?? fn.input_schema ?? {};
            return { name: String(fn.name ?? ""), properties: schema.properties ?? {}, required: schema.required ?? [] };
        })
        .filter((tool) => tool.name);
}

function pick(tools, pattern) {
    return tools.find((tool) => pattern.test(tool.name)) ?? null;
}

/** Arguments for a tool, filled by what its schema calls each field. */
function argsFor(tool, values) {
    const args = {};
    for (const key of Object.keys(tool.properties)) {
        const lower = key.toLowerCase().replace(/[_-]/g, "");
        if (["command", "cmd"].includes(lower)) args[key] = values.command;
        else if (["filepath", "path", "file", "absolutepath"].includes(lower)) args[key] = values.path;
        else if (["oldstring", "old", "search"].includes(lower)) args[key] = values.oldString;
        else if (["newstring", "new", "replace"].includes(lower)) args[key] = values.newString;
        else if (lower === "content") args[key] = values.content;
        else if (lower === "description") args[key] = values.description;
    }
    for (const key of tool.required) if (!(key in args)) args[key] = values[key] ?? "";
    return args;
}

/** The next tool call of the E2E-TOOLS script, or null once it is over. */
function nextToolCall(body, messages) {
    const tools = toolsOf(body);
    const step = toolResultsSinceUser(messages);
    const file = "/tmp/e2e-tools.txt";
    const plan = [
        [/^(bash|shell|run_?shell_?command|exec)$/i, { command: `printf 'e2e-original\\n' > ${file}`, description: "Write the e2e file" }],
        [/^(read|read_?file|view)$/i, { path: file, description: "Read the e2e file" }],
        [/^(edit|edit_?file|str_?replace)/i, { path: file, oldString: "e2e-original", newString: "e2e-edited", description: "Edit the e2e file" }]
    ];
    const entry = plan[step];
    if (!entry) return null;
    const tool = pick(tools, entry[0]);
    if (!tool) return null;
    return { id: `call_e2e_${step}`, name: tool.name, args: argsFor(tool, entry[1]) };
}

function answerFor(text) {
    const sha = createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
    const marker = /E2E-[A-Za-z0-9-]+/.exec(text)?.[0] ?? "E2E-NONE";
    return `E2E-ACK ${marker} ${sha} len=${Buffer.byteLength(text, "utf8")}`;
}

function sse(res, data, event) {
    if (event) res.write(`event: ${event}\n`);
    res.write(`data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
}

/** Stream `words` (or one tool call) the OpenAI way. */
async function openaiReply(req, res, body, plan) {
    const id = `chatcmpl-e2e-${Date.now()}`;
    const chunk = (delta, finish = null) => ({
        id,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: body.model ?? MODEL,
        choices: [{ index: 0, delta, finish_reason: finish }]
    });
    if (!body.stream) {
        const message = plan.tool
            ? {
                  role: "assistant",
                  content: null,
                  tool_calls: [{ id: plan.tool.id, type: "function", function: { name: plan.tool.name, arguments: JSON.stringify(plan.tool.args) } }]
              }
            : { role: "assistant", content: plan.words.join("") };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
            JSON.stringify({
                id,
                object: "chat.completion",
                created: Math.floor(Date.now() / 1000),
                model: body.model ?? MODEL,
                choices: [{ index: 0, message, finish_reason: plan.tool ? "tool_calls" : "stop" }],
                usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 }
            })
        );
        return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    sse(res, chunk({ role: "assistant", content: "" }));
    for (const thought of plan.reasoning ?? []) sse(res, chunk({ reasoning_content: thought }));
    if (plan.tool) {
        sse(
            res,
            chunk({
                tool_calls: [{ index: 0, id: plan.tool.id, type: "function", function: { name: plan.tool.name, arguments: JSON.stringify(plan.tool.args) } }]
            })
        );
        sse(res, chunk({}, "tool_calls"));
    } else {
        for (const word of plan.words) {
            if (res.destroyed) return;
            sse(res, chunk({ content: word }));
            if (plan.live) plan.live.words += 1;
            if (plan.delayMs) await new Promise((resolve) => setTimeout(resolve, plan.delayMs));
        }
        sse(res, chunk({}, "stop"));
    }
    sse(res, { ...chunk({}, null), choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } });
    sse(res, "[DONE]");
    res.end();
}

/** The same, the Anthropic Messages way. */
async function anthropicReply(req, res, body, plan) {
    const id = `msg_e2e_${Date.now()}`;
    const usage = { input_tokens: plan.tokens ?? 10, output_tokens: 10 };
    const content = plan.tool
        ? [{ type: "tool_use", id: plan.tool.id, name: plan.tool.name, input: plan.tool.args }]
        : [{ type: "text", text: plan.words.join("") }];
    const stop = plan.tool ? "tool_use" : "end_turn";
    if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id, type: "message", role: "assistant", model: body.model ?? MODEL, content, stop_reason: stop, stop_sequence: null, usage }));
        return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    sse(res, { type: "message_start", message: { id, type: "message", role: "assistant", model: body.model ?? MODEL, content: [], stop_reason: null, stop_sequence: null, usage } }, "message_start");
    if (plan.tool) {
        sse(res, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: plan.tool.id, name: plan.tool.name, input: {} } }, "content_block_start");
        sse(res, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(plan.tool.args) } }, "content_block_delta");
    } else {
        sse(res, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, "content_block_start");
        for (const word of plan.words) {
            if (res.destroyed) return;
            sse(res, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: word } }, "content_block_delta");
            if (plan.live) plan.live.words += 1;
            if (plan.delayMs) await new Promise((resolve) => setTimeout(resolve, plan.delayMs));
        }
    }
    sse(res, { type: "content_block_stop", index: 0 }, "content_block_stop");
    sse(res, { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 10 } }, "message_delta");
    sse(res, { type: "message_stop" }, "message_stop");
    res.end();
}

/** A Responses API request's `input` items as the chat messages the rest of this stub reads. */
function responsesMessages(input) {
    if (!Array.isArray(input)) return [];
    return input.flatMap((item) => {
        if (item?.type === "function_call_output" || item?.type === "custom_tool_call_output")
            return [{ role: "tool", tool_call_id: item.call_id, content: textOf(item.output) }];
        if (item?.type === "message" || typeof item?.role === "string") return [{ role: item.role, content: item.content }];
        return [];
    });
}

/** The shell as Codex's newer models have it: a script run by `exec`. */
const SCRIPTED_SHELL = "Bash";

/**
 * The tools of a Responses request. Codex's newer models send none in `tools`:
 * they come as an `additional_tools` item, in namespaces, and the shell is
 * reached from the JavaScript its `exec` tool runs.
 */
function responsesTools(body) {
    const listed = (body.input ?? []).filter((item) => item?.type === "additional_tools").flatMap((item) => item.tools ?? []);
    const tools = [...(body.tools ?? []), ...listed].flatMap((tool) => (tool?.type === "namespace" ? (tool.tools ?? []) : [tool]));
    if (!tools.some((tool) => tool.type === "custom" && tool.name === "exec")) return tools;
    return [...tools, { type: "function", name: SCRIPTED_SHELL, parameters: { properties: { command: { type: "string" }, description: { type: "string" } } } }];
}

/** A tool call as the item Codex reads it from. */
function responsesCall(body, tool) {
    const at = { id: `call_item_${Date.now()}`, status: "completed", call_id: tool.id };
    const own = responsesTools({ ...body, tools: undefined }).some((one) => one.name === SCRIPTED_SHELL);
    if (own && tool.name === SCRIPTED_SHELL) {
        const args = JSON.stringify({ cmd: tool.args.command, yield_time_ms: 30_000 });
        return { ...at, type: "custom_tool_call", name: "exec", input: `text(await tools.exec_command(${args}));` };
    }
    return { ...at, type: "function_call", name: tool.name, arguments: JSON.stringify(tool.args) };
}

/** Stream the reply the Responses way, which is what Codex speaks. */
async function responsesReply(req, res, body, plan) {
    const id = `resp_e2e_${Date.now()}`;
    const itemId = `msg_e2e_${Date.now()}`;
    const text = (plan.words ?? []).join("");
    const usage = { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 20 };
    const base = { id, object: "response", created_at: Math.floor(Date.now() / 1000), model: body.model ?? MODEL };
    const done = { id: itemId, type: "message", status: "completed", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] };
    if (body.stream === false) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ...base, status: "completed", output: [done], usage }));
        return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    sse(res, { type: "response.created", response: { ...base, status: "in_progress", output: [] } }, "response.created");
    if (plan.tool) {
        const item = responsesCall(body, plan.tool);
        sse(res, { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress" } }, "response.output_item.added");
        sse(res, { type: "response.output_item.done", output_index: 0, item }, "response.output_item.done");
        sse(res, { type: "response.completed", response: { ...base, status: "completed", output: [item], usage } }, "response.completed");
        res.end();
        return;
    }
    sse(res, { type: "response.output_item.added", output_index: 0, item: { id: itemId, type: "message", status: "in_progress", role: "assistant", content: [] } }, "response.output_item.added");
    sse(res, { type: "response.content_part.added", item_id: itemId, output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } }, "response.content_part.added");
    for (const word of plan.words) {
        if (res.destroyed) return;
        sse(res, { type: "response.output_text.delta", item_id: itemId, output_index: 0, content_index: 0, delta: word }, "response.output_text.delta");
        if (plan.live) plan.live.words += 1;
        if (plan.delayMs) await new Promise((resolve) => setTimeout(resolve, plan.delayMs));
    }
    sse(res, { type: "response.output_text.done", item_id: itemId, output_index: 0, content_index: 0, text }, "response.output_text.done");
    sse(res, { type: "response.content_part.done", item_id: itemId, output_index: 0, content_index: 0, part: done.content[0] }, "response.content_part.done");
    sse(res, { type: "response.output_item.done", output_index: 0, item: done }, "response.output_item.done");
    sse(res, { type: "response.completed", response: { ...base, status: "completed", output: [done], usage } }, "response.completed");
    res.end();
}

/** The screen tour's scripted answers, or null when `text` asks for none. */
function tourPlan(body, messages, text) {
    if (text.includes("TOUR-THINK")) {
        return {
            tag: "think",
            reasoning: ["Reading the question. ", "Choosing what to say."],
            words: ["The tour answer ", "is ready."]
        };
    }
    if (text.includes("TOUR-CHART")) {
        const chart = pick(toolsOf(body), /^polar_show$/);
        if (chart && toolResultsSinceUser(messages) === 0) {
            const view = {
                kind: "chart",
                type: "bar",
                categories: ["Monday", "Tuesday", "Wednesday"],
                series: [{ label: "Runs", values: [3, 5, 2] }]
            };
            return { tag: "chart", tool: { id: "call_tour_chart", name: chart.name, args: { title: "Runs per day", view } } };
        }
        return { tag: "chart", words: ["Chart drawn."] };
    }
    if (text.includes("TOUR-BOARD")) {
        const board = pick(toolsOf(body), /^mcp_.*__board$/);
        const done = JSON.stringify(messages).includes("call_tour_board");
        // A connector's tools are loaded when they are asked for.
        const find = pick(toolsOf(body), /^find_tools$/);
        if (!board && find && toolResultsSinceUser(messages) === 0)
            return { tag: "board", tool: { id: "call_tour_find", name: find.name, args: { query: "show the team's board" } } };
        if (board && !done)
            return { tag: "board", tool: { id: "call_tour_board", name: board.name, args: { team: "Tour" } } };
        return { tag: "board", words: [done ? "Board shown." : "No board to show."] };
    }
    if (text.includes("TOUR-SLOW")) {
        const words = Array.from({ length: 20 }, (_, index) => `tour-${index} `);
        return { tag: "tour-slow", words: [...words, "tour-slow-end"], delayMs: 400 };
    }
    const marker = /TOUR-[A-Z0-9]+/.exec(text)?.[0];
    return marker ? { tag: "tour", words: [`Tour reply for ${marker}.`] } : null;
}

/**
 * A connector with a view of its own (`POST /mcp`), for the tour: `board`
 * answers with a page, and the page's button runs `add`, which asks first.
 */
const BOARD_URI = "ui://tour/board";
const BOARD_TOOLS = [
    {
        name: "board",
        title: "Show the board",
        description: "Shows the team's board",
        inputSchema: { type: "object", properties: { team: { type: "string" } } },
        annotations: { readOnlyHint: true },
        _meta: { ui: { resourceUri: BOARD_URI } }
    },
    {
        name: "add",
        title: "Add a card",
        description: "Adds a card to the board",
        inputSchema: { type: "object", properties: { title: { type: "string" } } },
        _meta: { ui: { visibility: ["app"] } }
    }
];
const BOARD_PAGE = `<!doctype html><html><body style="margin:0;padding:12px;font:14px sans-serif">
<h1 id="team" style="font-size:16px;margin:0 0 8px">Loading</h1><ul id="cards"></ul>
<form id="form"><button>Add a card</button></form>
<script>
let last = 0;
const waiting = new Map();
const send = (message) => parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
const ask = (method, params) => new Promise((ok, no) => {
    waiting.set(++last, [ok, no]);
    send({ id: last, method, params });
});
const show = (cards) => {
    document.getElementById("cards").replaceChildren(...cards.map((card) => {
        const row = document.createElement("li");
        row.textContent = card;
        return row;
    }));
    const { scrollHeight } = document.documentElement;
    send({ method: "ui/notifications/size-changed", params: { width: 1, height: scrollHeight } });
};
addEventListener("message", ({ data }) => {
    if (data.method === "ui/notifications/tool-input")
        document.getElementById("team").textContent = "Board of " + data.params.arguments.team;
    else if (data.method === "ui/notifications/tool-result") show(data.params.structuredContent.cards);
    else if (waiting.has(data.id)) {
        const [ok, no] = waiting.get(data.id);
        if (data.error) no(new Error(data.error.message));
        else ok(data.result);
    }
});
document.getElementById("form").addEventListener("submit", (event) => {
    event.preventDefault();
    ask("tools/call", { name: "add", arguments: { title: "Third card" } }).then(
        (result) => {
            show(result.structuredContent.cards);
            return ask("ui/update-model-context", {
                content: [{ type: "text", text: "BOARD-NOTE three cards" }]
            });
        },
        (error) => show([error.message])
    );
});
ask("ui/initialize", { protocolVersion: "2026-01-26", appCapabilities: {} }).then(() =>
    send({ method: "ui/notifications/initialized", params: {} })
);
</script></body></html>`;

/** One message to the connector, or null for a notice, which has no answer. */
function connectorReply({ id, method, params }) {
    if (id === undefined) return null;
    const cards = ["First card", "Second card"];
    const results = {
        initialize: () => ({
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: "Tour board", version: "1.0.0" }
        }),
        ping: () => ({}),
        "tools/list": () => ({ tools: BOARD_TOOLS }),
        "tools/call": () => {
            const all = params.name === "add" ? [...cards, params.arguments.title] : cards;
            return {
                content: [{ type: "text", text: `${all.length} cards` }],
                structuredContent: { cards: all }
            };
        },
        "resources/read": () => ({
            contents: [{ uri: params.uri, mimeType: "text/html;profile=mcp-app", text: BOARD_PAGE }]
        })
    };
    const result = results[method]?.();
    return result
        ? { jsonrpc: "2.0", id, result }
        : { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
}

/** What each night script has done, for the test (`/_e2e/night`). */
const nights = new Map();

function nightRecord(name) {
    if (!nights.has(name)) nights.set(name, { sent: {}, results: {}, faults: [], judged: 0 });
    return nights.get(name);
}

/** The night script a conversation belongs to, from what the person wrote in it. */
function nightName(messages) {
    for (const message of messages) {
        if (message?.role !== "user") continue;
        const found = /NIGHT-([A-Z0-9]+)/.exec(textOf(message.content));
        if (found) return found[1];
    }
    return null;
}

/** The results of this script's tool calls already in the conversation, by step. */
function nightResults(name, messages) {
    const results = new Map();
    const prefix = `call_night_${name}_`;
    for (const message of messages) {
        // The other tools' way: a message per result, which names its call or,
        // as the Responses API's items do here, carries it beside the text.
        const call = String(message?.tool_call_id ?? "");
        if (message?.role === "tool" && call.startsWith(prefix)) results.set(call.slice(prefix.length), textOf(message.content));
        const parts = Array.isArray(message?.content) ? message.content : [];
        for (const part of parts) {
            if (part?.type === "tool_result" && String(part.tool_use_id).startsWith(prefix))
                results.set(part.tool_use_id.slice(prefix.length), textOf(part.content));
        }
    }
    return results;
}

const bash = (command, extra = {}) => ({ tool: /^(bash|shell|shell_command|exec_command|run_shell_command)$/i, args: { command, description: "Night step", ...extra } });

function nightSteps(name) {
    const broken = name === "N17" ? " && echo broken > night-broken.txt" : "";
    // Long enough for the test to restart the dashboard, or to press Stop.
    const sleep = name === "N11" ? 75 : name === "N22" ? 300 : name === "N24C" ? 240 : 0;
    // Tasks that run together touch different files, so none of them conflicts.
    const line = name.startsWith("N24") ? "" : `echo 'night ${name}' >> README.md`;
    const question = {
        question: "Which wording should the line use?",
        header: "Wording",
        multiSelect: false,
        options: [
            { label: "Plain", description: "A plain line" },
            { label: "Long", description: "A longer line" }
        ]
    };
    return [
        { id: "ask", tool: /^AskUserQuestion$/, args: { questions: [question] } },
        { id: "permission", ...bash(`mkdir -p notes && date > notes/${name}.txt`) },
        // Asked about in every mode but full access: it writes to the remote.
        { id: "risky", ...bash(`git push origin HEAD:refs/heads/night-risky-${name}`) },
        // Not `sleep`: the tool refuses a long one in the foreground.
        ...(sleep ? [{ id: "sleep", ...bash(`node -e "setTimeout(() => {}, ${sleep * 1000})"`, { timeout: 600_000 }) }] : []),
        { id: "commit", ...bash(`${line || "true"}${broken} && git add -A && git commit -qm 'night: ${name}'`) }
    ];
}

/** A step's arguments under the names this tool calls them by. */
function nightArgs(tool, args) {
    if (!args.command || "command" in tool.properties && tool.properties.command.type !== "array") return args;
    const list = tool.properties.command?.type === "array";
    return { [list ? "command" : "cmd"]: list ? ["bash", "-lc", args.command] : args.command };
}

/** The agent's turn for a night script: a tool call, an error to retry, or words. */
function nightPlan(name, body, messages) {
    const record = nightRecord(name);
    const results = nightResults(name, messages);
    for (const [step, text] of results) record.results[step] ??= { at: Date.now(), text };
    // After the conversation was summarized its earlier calls are gone from it:
    // what was done stays done.
    if (record.compacted) for (const [step, { text }] of Object.entries(record.results)) results.set(step, text);
    // A provider that refuses once: the turn fails and Polaris tries it again.
    if (name === "N10" && !record.faults.includes(400)) {
        record.faults.push(400);
        return { tag: "night", status: 400, error: "invalid_request_error" };
    }
    // The tool retries these by itself.
    if (results.size > 0) {
        for (const [status, error, headers] of [
            [500, "api_error", {}],
            [429, "rate_limit_error", { "retry-after": "2" }]
        ]) {
            if (record.faults.includes(status)) continue;
            record.faults.push(status);
            return { tag: "night", status, error, headers };
        }
    }
    const steps = lastUserText(messages).includes("NIGHT-FIX")
        ? [{ id: "fix", ...bash("git rm -q night-broken.txt && git commit -qm 'night: fix the check'") }]
        : nightSteps(name);
    const tools = toolsOf(body);
    for (const step of steps) {
        if (results.has(step.id)) continue;
        const tool = pick(tools, step.tool);
        if (!tool) continue;
        record.sent[step.id] ??= Date.now();
        // N16 says its window is nearly full until the conversation is summarized.
        const tokens = name === "N16" && !record.compacted && results.size > 0 ? 975_000 : undefined;
        return { tag: "night", tokens, tool: { id: `call_night_${name}_${step.id}`, name: tool.name, args: nightArgs(tool, step.args) } };
    }
    return { tag: "night", words: ["The line is added and committed.\n", "TASK COMPLETE"] };
}

/** The goal judge's answer: not met the first time a task is judged, then met. */
function judgePlan(text) {
    const record = nightRecord(/NIGHT-([A-Z0-9]+)/.exec(text)?.[1] ?? "none");
    record.judged += 1;
    const verdict =
        record.judged === 1
            ? { verdict: "not_met", reason: "Nothing shows the work was checked." }
            : { verdict: "met", reason: "The commit is shown." };
    return { tag: "judge", words: [JSON.stringify(verdict)] };
}
/** The review scripts' turns, and which held ones may go on (`/_e2e/release`). */
const released = new Set();

/** The finding the review scripts report, in the fixture file of review.e2e.ts. */
const FINDING = {
    path: "shipping.js",
    line: 3,
    side: "RIGHT",
    severity: "major",
    title: "The loop reads one item past the end",
    body: "`i <= items.length` reads `items[items.length]`, which is undefined.",
    evidence: "for (let i = 0; i <= items.length; i++) sum += items[i].price;"
};

const personTexts = (messages) =>
    messages.filter((message) => message?.role === "user").map((message) => textOf(message.content)).join("\n");

/** What each tool call of this script answered so far, in order, as [step, text]. */
function reviewResults(messages) {
    const results = [];
    for (const message of messages) {
        const parts = Array.isArray(message?.content) ? message.content : [];
        for (const part of parts) {
            const id = String(part?.tool_use_id ?? "");
            if (part?.type === "tool_result" && id.startsWith("call_review_"))
                results.push([id.split("_")[2], textOf(part.content)]);
        }
    }
    return results;
}

/** A review run's turn: a tool call, or words once it is done. Null when the
 *  request is none of the review scripts'. */
function reviewPlan(body, messages) {
    const tools = toolsOf(body);
    const checkout = pick(tools, /(^|__)checkout_pr$/);
    if (!checkout) return null;
    const asked = personTexts(messages);
    const answer = /ANSWER-ME-(\d+)/.exec(asked)?.[1];
    const autofix = /Autofix pull request #/.test(asked);
    const kind = /REVIEW-(OK|SLOW|ERR|NOISE)/.exec(asked)?.[1];
    if (!answer && !autofix && !kind) return null;
    const number = Number(/pull request #(\d+)/.exec(asked)?.[1] ?? 0);
    const results = reviewResults(messages);
    const done = (words) => ({ tag: "review", words: [words] });
    const call = (step, tool, args) => ({
        tag: "review",
        tool: { id: `call_review_${step}_${results.length}`, name: tool.name, args }
    });
    const ran = (step) => results.some(([name]) => name === step);
    if (answer) {
        const reply = pick(tools, /(^|__)reply_to_review_comment$/);
        if (!reply || ran("reply")) return done("Answered.");
        const text = "POLAR-ANSWER: the last pass reads past the end of the list.";
        return call("reply", reply, argsFor(reply, { pull_number: number, comment_id: Number(answer), body: text }));
    }
    if (autofix) {
        const shell = pick(tools, /^Bash$|(^|__)shell$/);
        const push = pick(tools, /(^|__)push_branch$/);
        if (!ran("checkout")) return call("checkout", checkout, { pull_number: number });
        const command = "sed -i 's/i <= items.length/i < items.length/' shipping.js && git commit -qam 'review: fix the finding'";
        if (!ran("fix") && shell)
            return call("fix", shell, argsFor(shell, { command: push ? command : `${command} && git push`, description: "Fix the finding" }));
        if (!ran("push") && push) return call("push", push, {});
        return done("The finding is fixed and pushed.");
    }
    if (kind === "ERR") return { tag: "review", status: 400, error: "invalid_request_error" };
    if (kind === "NOISE") return done("Bananas are yellow. I have nothing else to add.");
    const review = pick(tools, /(^|__)create_pull_request_review$/);
    if (!review) return null;
    const post = () =>
        call("post", review, {
            pull_number: number,
            body: "> [!IMPORTANT]\n> One change is needed before merging.",
            comments: [FINDING]
        });
    const hold = kind === "SLOW" ? "SLOW" : undefined;
    if (!ran("checkout")) return { ...call("checkout", checkout, { pull_number: number }), hold };
    const posts = results.filter(([name]) => name === "post");
    if (posts.length === 0) return post();
    const [lastStep, last] = results[results.length - 1];
    if (posts.length > 3) return done("Done.");
    // The product asks for proof once, may list unread parts once, and says when
    // commits landed meanwhile: a model does what it is told.
    if (lastStep === "checkout") return post();
    if (/new commits were pushed/i.test(last)) return call("checkout", checkout, { pull_number: number });
    if (/verification pass|pre-flight|unread/i.test(last)) return post();
    return done("The review is posted.");
}

/** The key that was refused first: it stays refused for the rest of the run. */
let limitedKey = "";

function planFor(body, messages) {
    const text = lastUserText(messages);
    // Only the agent's own turn offers tools. The side calls an agent makes
    // about the same text (a title, a topic check) are answered at once, so
    // they are never the slow reply a test interrupts.
    const agentTurn = Array.isArray(body.tools) && body.tools.length > 0;
    // A conversation too long for its window: the tool asks for a summary and
    // goes on from that alone.
    if (/summary of (the|our|this) conversation/i.test(text) && nightName(messages) === "N16") {
        nightRecord("N16").compacted = true;
        return { tag: "compact", words: ["<summary>The task is NIGHT-N16: add a line to README.md and commit it. ", "The notes file is written.</summary>"] };
    }
    const tour = text.includes("TOUR-") ? tourPlan(body, messages, text) : null;
    // A chat with no tool switched on still gets its script; a side call (a
    // title, a check) is told apart by not streaming.
    if (tour && (agentTurn || body.stream)) return tour;
    if (!agentTurn) return { tag: "ack", words: [answerFor(text)] };
    const review = reviewPlan(body, messages);
    if (review) return review;
    // The person commits this one from the session, so the agent must not.
    if (text.includes("D8-WRITE") && toolResultsSinceUser(messages) === 0) {
        const shell = pick(toolsOf(body), /^Bash$/);
        const command = "echo broken > night-broken.txt && echo 'from the session' >> README.md";
        if (shell)
            return { tag: "d8", tool: { id: "call_d8_write", name: shell.name, args: { command, description: "Write" } } };
    }
    const night = nightName(messages);
    if (night) return nightPlan(night, body, messages);
    // The note an agent starts with after a switch quotes what was said before,
    // the scripts' markers included: it is answered, not acted on.
    if (text.includes("<polaris-handoff")) return { tag: "handoff", words: [answerFor(text)] };
    if (text.includes("E2E-SLOW")) {
        return { tag: "slow", words: Array.from({ length: 300 }, (_, index) => `slow-${index} `), delayMs: 400 };
    }
    if (text.includes("E2E-TOOLS")) {
        const tool = nextToolCall(body, messages);
        return tool ? { tag: "tools", tool } : { tag: "tools", words: ["E2E-TOOLS-DONE"] };
    }
    return { tag: "ack", words: [answerFor(text)] };
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://stub");
    const path = url.pathname.replace(/\/+$/, "");
    try {
        if (req.method === "GET" && path === "/_e2e/requests") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(requests));
            return;
        }
        if (req.method === "GET" && path === "/_e2e/aborts") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(aborts));
            return;
        }
        if (req.method === "GET" && path === "/_e2e/night") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(Object.fromEntries(nights)));
            return;
        }
        if (req.method === "GET" && path === "/_e2e/streaming") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify([...streaming.values()]));
            return;
        }
        if (req.method === "GET" && path.endsWith("/models")) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ object: "list", data: [{ id: MODEL, object: "model", owned_by: "e2e", type: "model", display_name: "E2E model" }] }));
            return;
        }
        if (req.method === "POST" && path === "/_e2e/release") {
            released.add("SLOW");
            res.writeHead(204).end();
            return;
        }
        if (req.method !== "POST") {
            res.writeHead(404).end();
            return;
        }
        const raw = await readBody(req);
        const body = raw ? JSON.parse(raw) : {};
        if (path === "/mcp") {
            const reply = connectorReply(body);
            res.writeHead(reply ? 200 : 202, { "content-type": "application/json" });
            res.end(reply ? JSON.stringify(reply) : undefined);
            return;
        }
        // A Responses request carries `input`; the record and the rules below
        // read it as the chat messages every other request has.
        if (path.endsWith("/responses") && !Array.isArray(body.messages)) {
            body.messages = responsesMessages(body.input);
            body.tools = responsesTools(body);
        }
        // Fixture keys, so the record may name them: the rotation test reads which asked.
        const key = String(req.headers.authorization ?? req.headers["x-api-key"] ?? "").replace(/^Bearer /, "");
        record(path, body, key);
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const asked = lastUserText(messages);
        // A streamed request is the conversation itself, not a title or a check that quotes it.
        if (body.stream && asked.includes("TOUR-429") && (!limitedKey || limitedKey === key)) {
            limitedKey = key;
            res.writeHead(429, { "content-type": "application/json", "retry-after": "60" });
            res.end(JSON.stringify({ error: { message: "Rate limit reached", type: "rate_limit_error", code: "rate_limit_exceeded" } }));
            return;
        }
        if (body.stream && asked.includes("TOUR-ERROR")) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: "The scripted model refused this request", type: "invalid_request_error" } }));
            return;
        }
        // Polaris's own judge of a goal (`lib/polar/goal-service.ts`), told by its
        // instructions; it does not stream, so neither does the answer.
        const judging =
            raw.includes("You judge whether a goal's completion condition holds") && raw.includes("NIGHT-");
        if (judging) body.stream = body.stream === true;
        // A token count is not a turn, and must not use up a night step.
        const plan = judging
            ? judgePlan(raw)
            : path.endsWith("count_tokens")
              ? { tag: "count", words: [] }
              : planFor(body, messages);
        // A held turn waits for the test; a client that gave up ends the wait.
        while (plan.hold && !released.has(plan.hold) && !res.destroyed)
            await new Promise((resolve) => setTimeout(resolve, 500));
        if (res.destroyed) return;
        if (plan.status) {
            res.writeHead(plan.status, { "content-type": "application/json", ...plan.headers });
            res.end(JSON.stringify({ type: "error", error: { type: plan.error, message: "Scripted night failure" } }));
            return;
        }
        if (plan.tag === "slow") {
            const id = nextStream++;
            plan.live = { id, at: Date.now(), tag: plan.tag, words: 0 };
            streaming.set(id, plan.live);
        }
        res.on("close", () => {
            if (plan.live) streaming.delete(plan.live.id);
            if (!res.writableEnded) aborts.push({ at: Date.now(), path, tag: plan.tag });
        });
        if (path.endsWith("/chat/completions")) await openaiReply(req, res, body, plan);
        else if (path.endsWith("/responses")) await responsesReply(req, res, body, plan);
        else if (path.endsWith("/messages") || path.endsWith("/messages/count_tokens")) {
            if (path.endsWith("count_tokens")) {
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ input_tokens: 10 }));
            } else await anthropicReply(req, res, body, plan);
        } else {
            res.writeHead(404, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { message: `The stub does not serve ${path}` } }));
        }
    } catch (caught) {
        console.error("stub:", caught);
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "stub failure" } }));
    }
});

server.listen(PORT, "0.0.0.0", () => console.log(`The model stub listens on ${PORT}.`));

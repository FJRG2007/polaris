// A stand-in gateway: each test says how it answers, and reads back what was asked.
import { createServer } from "node:http";

export async function stub(handler) {
    const calls = [];
    const server = createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const raw = Buffer.concat(chunks);
        const call = {
            method: request.method,
            path: request.url,
            headers: request.headers,
            raw,
            body: String(request.headers["content-type"]).startsWith("application/json") ? JSON.parse(raw) : null
        };
        calls.push(call);
        await handler(call, response, calls.length);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        calls,
        close: () => {
            server.closeAllConnections();
            return new Promise((resolve) => server.close(resolve));
        }
    };
}

export function json(response, status, body, headers = {}) {
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(JSON.stringify(body));
}

export const refusal = (type, message, code = null) => ({ error: { message, type, param: null, code } });

export function completion(message, extra = {}) {
    return {
        id: "chatcmpl-test",
        object: "chat.completion",
        model: "auto",
        choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: message.tool_calls ? "tool_calls" : "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        ...extra
    };
}

export const chunk = (delta, finish = null) => ({
    object: "chat.completion.chunk",
    model: "auto",
    choices: [{ index: 0, delta, finish_reason: finish }]
});

export const frames = (chunks, done = true) =>
    chunks.map((entry) => `data: ${JSON.stringify(entry)}\n\n`).join("") + (done ? "data: [DONE]\n\n" : "");

/** An event stream written a few bytes at a time, so every boundary is crossed. */
export async function sse(response, text, { size = 7, headers = {} } = {}) {
    response.writeHead(200, { "content-type": "text/event-stream", ...headers });
    const bytes = Buffer.from(text);
    for (let at = 0; at < bytes.length; at += size) {
        response.write(bytes.subarray(at, at + size));
        await new Promise((resolve) => setImmediate(resolve));
    }
    response.end();
}

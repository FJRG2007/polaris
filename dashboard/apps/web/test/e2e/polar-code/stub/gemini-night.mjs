/**
 * The night scripts (stub/model-stub.mjs) for Gemini CLI, which speaks Google's
 * wire: its request is read as the chat request the model stub scripts, and the
 * scripted answer is handed back as Google's.
 *
 * Fixture only. Reads E2E_STUB_PORT (4010).
 */

const MODEL_STUB = `http://127.0.0.1:${process.env.E2E_STUB_PORT ?? 4010}`;

/** The scripted id of each call, by what it asked for: Google's wire may drop it. */
const calls = new Map();
const callKey = (call) => JSON.stringify([call?.name, call?.args?.command ?? call?.args ?? null]);

/** Google's `contents` and tools as a chat request. */
export function asChat(body) {
    const messages = [];
    let waiting = [];
    for (const { role, parts = [] } of body.contents ?? []) {
        if (role === "model") {
            waiting = parts.flatMap((part) => (part.functionCall ? [calls.get(callKey(part.functionCall)) ?? "call_unknown"] : []));
            messages.push({ role: "assistant", content: parts.map((part) => part.text ?? "").join("") });
            continue;
        }
        for (const part of parts) {
            if (part.functionResponse)
                messages.push({
                    role: "tool",
                    tool_call_id: waiting.shift() ?? "call_unknown",
                    content: JSON.stringify(part.functionResponse.response ?? "")
                });
        }
        const text = parts.map((part) => part.text ?? "").join("\n").trim();
        if (text) messages.push({ role: "user", content: text });
    }
    const tools = (body.tools ?? [])
        .flatMap((tool) => tool.functionDeclarations ?? [])
        .map((each) => ({
            type: "function",
            function: { name: each.name, parameters: each.parametersJsonSchema ?? each.parameters ?? {} }
        }));
    return { model: "e2e-night", stream: false, messages, tools };
}

/** What the script answers: `{ status }` for a fault, else the one part to send. */
export async function nightAnswer(body) {
    const response = await fetch(`${MODEL_STUB}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(asChat(body))
    });
    if (!response.ok) return { status: response.status };
    const { message } = (await response.json()).choices[0];
    const asked = message.tool_calls?.[0];
    if (!asked) return { part: { text: message.content } };
    const functionCall = { name: asked.function.name, args: JSON.parse(asked.function.arguments) };
    calls.set(callKey(functionCall), asked.id);
    return { part: { functionCall } };
}

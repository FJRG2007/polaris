/** What the chat and its handler say to each other. No key, no model choice. */

import { readSse } from "@onpolaris/polar/sse";

export interface Attachment {
    name: string;
    type: string;
    /** A `data:` URL. */
    url: string;
}

export interface ChatMessage {
    id: string;
    role: "user" | "assistant";
    text: string;
    attachments?: Attachment[];
}

export type ChatEvent =
    | { type: "text"; text: string; }
    | { type: "error"; message: string; }
    | { type: "done"; };

export interface SendOptions {
    endpoint: string;
    messages: readonly ChatMessage[];
    headers?: Record<string, string> | undefined;
    signal?: AbortSignal | undefined;
    fetch?: typeof fetch | undefined;
}

/** Ask the handler, and read the answer as it is written. Throws what it refused. */
export async function* ask(options: SendOptions): AsyncGenerator<string> {
    const send = options.fetch ?? fetch;
    const response = await send(options.endpoint, {
        method: "POST",
        headers: { ...options.headers, "content-type": "application/json" },
        body: JSON.stringify({
            messages: options.messages.map(({ role, text, attachments }) => ({ role, text, attachments }))
        }),
        ...(options.signal ? { signal: options.signal } : {})
    });
    if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => null)) as { error?: unknown; } | null;
        throw new Error(typeof body?.error === "string" ? body.error : `The chat answered ${response.status}.`);
    }
    for await (const message of readSse(response.body)) {
        let event: ChatEvent;
        try {
            event = JSON.parse(message.data) as ChatEvent;
        } catch {
            continue;
        }
        if (event.type === "text") yield event.text;
        else if (event.type === "error") throw new Error(event.message);
        else if (event.type === "done") return;
    }
    throw new Error("The answer stopped before it was complete.");
}

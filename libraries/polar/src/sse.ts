/** Server-sent events out of a byte stream, however the bytes are cut. */

export interface SseMessage {
    event: string;
    data: string;
    id: string | null;
}

export interface SseState {
    /** The server's asked reconnect delay, in milliseconds. */
    retry: number | null;
    lastId: string | null;
}

export async function* readSse(
    body: ReadableStream<Uint8Array>,
    state: SseState = { retry: null, lastId: null },
    onChunk?: () => void
): AsyncGenerator<SseMessage> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let event = "message";
    let data: string[] = [];
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return;
            onChunk?.();
            buffer += decoder.decode(value, { stream: true });
            for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
                const line = buffer.slice(0, end).replace(/\r$/, "");
                buffer = buffer.slice(end + 1);
                if (line === "") {
                    if (data.length > 0) yield { event, data: data.join("\n"), id: state.lastId };
                    event = "message";
                    data = [];
                    continue;
                }
                if (line.startsWith(":")) continue;
                const colon = line.indexOf(":");
                const field = colon < 0 ? line : line.slice(0, colon);
                const text = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
                if (field === "event") event = text;
                else if (field === "data") data.push(text);
                else if (field === "id") state.lastId = text;
                else if (field === "retry" && /^\d+$/.test(text)) state.retry = Number(text);
            }
        }
    } finally {
        // Whoever stops reading early also stops the download.
        void reader.cancel().catch(() => {});
    }
}

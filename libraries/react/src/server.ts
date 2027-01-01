/**
 * The server half of the chat: it holds the Polaris key, decides who may ask
 * and what is asked of the model. Web `Request` in, `Response` out.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
    Polar,
    PolarLimitError,
    PolarTimeoutError,
    PolarUnavailableError,
    type ContentPart,
    type Message,
    type PolarOptions,
    type Tool
} from "@onpolaris/polar";
import type { ChatEvent } from "./protocol.js";

export interface PolarHandlerOptions<User> extends PolarOptions {
    /**
     * Who is asking. Return null to refuse, or a Response of your own. There is
     * no default, so a handler is never open by accident.
     */
    authorize: (request: Request) => User | Response | null | Promise<User | Response | null>;
    /** Your rate or budget limit. Return false, or a Response, to refuse. */
    limit?: (user: User, request: Request) => boolean | Response | Promise<boolean | Response>;
    /** Instructions the model follows. The browser cannot add or change them. */
    system?: string | ((user: User) => string | Promise<string>);
    /** Usage tags for this person's calls. */
    tagsFor?: (user: User) => Record<string, string>;
    /** Tools the model may call; they run here. */
    tools?: Tool[];
    maxTokens?: number;
    /** Most messages and characters of a conversation. Defaults 50 and 200000. */
    maxMessages?: number;
    maxChars?: number;
    /** Largest request, attachments included. Default 10 MB. */
    maxBytes?: number;
    onError?: (error: unknown) => void;
}

const refuse = (status: number, error: string): Response => Response.json({ error }, { status });

async function readCapped(request: Request, most: number): Promise<string | null> {
    if (!request.body) return "";
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return text + decoder.decode();
        size += value.byteLength;
        if (size > most) {
            void reader.cancel().catch(() => {});
            return null;
        }
        text += decoder.decode(value, { stream: true });
    }
}

/** An attachment as the model reads it. Only inline data: a URL would be fetched server-side. */
function partOf(attachment: unknown): ContentPart | null {
    const { name, url } = (attachment ?? {}) as { name?: unknown; url?: unknown; };
    if (typeof url !== "string" || !url.startsWith("data:")) return null;
    if (url.startsWith("data:image/")) return { type: "image_url", image_url: { url } };
    return { type: "file", file: { file_data: url, ...(typeof name === "string" ? { filename: name } : {}) } };
}

/** The conversation the browser sent, or null: only what a person and the assistant said. */
export function readConversation(body: unknown, maxMessages: number, maxChars: number): Message[] | null {
    const sent = (body as { messages?: unknown; } | null)?.messages;
    if (!Array.isArray(sent) || sent.length === 0 || sent.length > maxMessages) return null;
    const messages: Message[] = [];
    let chars = 0;
    for (const entry of sent) {
        const { role, text, attachments } = (entry ?? {}) as {
            role?: unknown;
            text?: unknown;
            attachments?: unknown;
        };
        if (typeof text !== "string") return null;
        chars += text.length;
        if (role === "assistant") {
            messages.push({ role, content: text });
            continue;
        }
        if (role !== "user") return null;
        if (attachments === undefined || (Array.isArray(attachments) && attachments.length === 0)) {
            if (!text.trim()) return null;
            messages.push({ role, content: text });
            continue;
        }
        if (!Array.isArray(attachments) || attachments.length > 10) return null;
        const parts = attachments.map(partOf);
        if (parts.some((part) => part === null)) return null;
        messages.push({
            role,
            content: [...(text ? [{ type: "text" as const, text }] : []), ...(parts as ContentPart[])]
        });
    }
    return chars > maxChars || messages.at(-1)?.role !== "user" ? null : messages;
}

/** What the browser is told: never the gateway's own words, which may name accounts. */
function publicMessage(error: unknown): string {
    if (error instanceof PolarLimitError) return "The limit was reached. Try again later.";
    if (error instanceof PolarTimeoutError) return "The answer took too long. Try again.";
    if (error instanceof PolarUnavailableError) return "The assistant is unavailable right now. Try again.";
    return "The assistant could not answer.";
}

export function createPolarHandler<User>(options: PolarHandlerOptions<User>): (request: Request) => Promise<Response> {
    const { authorize, limit, system, tagsFor, tools, maxTokens, onError, ...client } = options;
    if (typeof authorize !== "function") throw new TypeError("createPolarHandler needs authorize.");
    const polar = new Polar(client);
    const maxMessages = options.maxMessages ?? 50;
    const maxChars = options.maxChars ?? 200_000;
    const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;

    return async (request) => {
        if (request.method !== "POST") return refuse(405, "Use POST.");
        // A form on another site cannot send JSON without a preflight this does not answer.
        if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
            return refuse(415, "Send JSON.");
        }
        const user = await authorize(request);
        if (user instanceof Response) return user;
        if (user === null || user === undefined) return refuse(401, "Sign in to use the chat.");
        const allowed = limit ? await limit(user, request) : true;
        if (allowed instanceof Response) return allowed;
        if (!allowed) return refuse(429, "The limit was reached. Try again later.");

        const raw = await readCapped(request, maxBytes);
        if (raw === null) return refuse(413, "The message is too large.");
        let body: unknown;
        try {
            body = JSON.parse(raw);
        } catch {
            return refuse(400, "Send JSON.");
        }
        const messages = readConversation(body, maxMessages, maxChars);
        if (!messages) return refuse(400, "This conversation cannot be sent.");

        const stream = polar.stream({
            messages,
            signal: request.signal,
            ...(system ? { system: typeof system === "string" ? system : await system(user) } : {}),
            ...(tagsFor ? { tags: tagsFor(user) } : {}),
            ...(tools ? { tools } : {}),
            ...(maxTokens ? { maxTokens } : {})
        });
        const encoder = new TextEncoder();
        const parts = stream[Symbol.asyncIterator]();
        const line = (event: ChatEvent) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
        return new Response(
            new ReadableStream<Uint8Array>({
                async pull(controller) {
                    try {
                        for (;;) {
                            const next = await parts.next();
                            if (next.done) {
                                controller.enqueue(line({ type: "done" }));
                                return controller.close();
                            }
                            if (next.value.type === "text") {
                                return controller.enqueue(line({ type: "text", text: next.value.text }));
                            }
                        }
                    } catch (error) {
                        onError?.(error);
                        controller.enqueue(line({ type: "error", message: publicMessage(error) }));
                        controller.close();
                    }
                },
                cancel() {
                    stream.abort();
                }
            }),
            {
                headers: {
                    "content-type": "text/event-stream; charset=utf-8",
                    "cache-control": "no-cache, no-transform",
                    "x-accel-buffering": "no"
                }
            }
        );
    };
}

/** The handler for a Node server or Express: `app.post("/api/polar", toNodeHandler(handler))`. */
export function toNodeHandler(handler: (request: Request) => Promise<Response>) {
    return async (incoming: IncomingMessage & { body?: unknown; }, outgoing: ServerResponse): Promise<void> => {
        const abort = new AbortController();
        outgoing.on("close", () => abort.abort());
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
            if (value !== undefined && !name.startsWith(":")) headers.set(name, String(value));
        }
        const init: RequestInit & { duplex?: "half"; } = {
            method: incoming.method ?? "GET",
            headers,
            signal: abort.signal
        };
        if (incoming.method !== "GET" && incoming.method !== "HEAD") {
            // A body parser that ran first has already read the stream.
            init.body =
                incoming.body === undefined
                    ? (incoming as unknown as NonNullable<RequestInit["body"]>)
                    : typeof incoming.body === "string"
                      ? incoming.body
                      : JSON.stringify(incoming.body);
            init.duplex = "half";
        }
        try {
            const response = await handler(new Request(`http://localhost${incoming.url ?? "/"}`, init));
            outgoing.writeHead(response.status, Object.fromEntries(response.headers));
            if (response.body) {
                for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) outgoing.write(chunk);
            }
            outgoing.end();
        } catch {
            if (!outgoing.headersSent) outgoing.writeHead(500);
            outgoing.end();
        }
    };
}

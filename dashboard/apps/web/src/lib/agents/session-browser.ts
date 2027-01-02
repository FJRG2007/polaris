/**
 * The dashboard's side of the worker browser: watching it and steering it, by
 * dialing the container's listener (session-browser-mcp.ts) the way a
 * preview is dialed. The caller has already checked that the reader owns the
 * session; this adds the key the container answers to, which never leaves the
 * server.
 *
 * Server-only.
 */

import { Readable } from "node:stream";
import { browserKey } from "./session-browser-link";
import * as protocol from "./session-browser-protocol";
import { PreviewError, requestSession } from "./session-preview";

export type BrowserFailure = "gone" | "closed" | "agentDriving" | "noBrowser" | "refused" | "unreachable";

export class BrowserError extends Error {
    public constructor(public readonly failure: BrowserFailure) {
        super(failure);
    }
}

function failureOf(error: unknown): BrowserFailure {
    if (error instanceof BrowserError) return error.failure;
    if (error instanceof PreviewError) {
        if (error.failure === "gone") return "gone";
        // Nothing listening: the agent has not started its browser server.
        if (error.failure === "refused") return "closed";
    }
    return "unreachable";
}

function headers(sessionId: string, extra: Record<string, string> = {}): Record<string, string> {
    return { authorization: `Bearer ${browserKey(sessionId)}`, ...extra };
}

/** The container's packet stream, passed through unchanged for the page to
 *  decode (`PacketReader`). Ends when `signal` aborts or the container stops. */
export async function openBrowserStream(sessionId: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const sent = await requestSession(sessionId, protocol.BROWSER_STREAM_PORT, {
        method: "GET",
        path: "/stream",
        headers: headers(sessionId),
        body: null,
        signal
    }).catch((error: unknown) => {
        throw new BrowserError(failureOf(error));
    });
    if (sent.response.statusCode !== 200) {
        sent.response.resume();
        throw new BrowserError("unreachable");
    }
    return Readable.toWeb(sent.response) as ReadableStream<Uint8Array>;
}

/** One call to the container's listener, its answer read whole up to `most`. */
async function call(
    sessionId: string,
    method: "GET" | "POST",
    path: string,
    body: string | null,
    signal: AbortSignal,
    most: number
): Promise<{ status: number; text: string }> {
    const sent = await requestSession(sessionId, protocol.BROWSER_STREAM_PORT, {
        method,
        path,
        headers: headers(
            sessionId,
            body === null
                ? {}
                : { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }
        ),
        body: body === null ? null : Readable.from([body]),
        signal
    }).catch((error: unknown) => {
        throw new BrowserError(failureOf(error));
    });
    const chunks: Buffer[] = [];
    let size = 0;
    const text = await new Promise<string>((resolve) => {
        const done = () => resolve(Buffer.concat(chunks).toString("utf8"));
        sent.response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size <= most) chunks.push(chunk);
        });
        sent.response.on("end", done);
        sent.response.on("error", done);
    });
    sent.done();
    return { status: sent.response.statusCode ?? 0, text };
}

/** The page's console and requests. */
export async function readBrowserLog(sessionId: string, signal: AbortSignal): Promise<protocol.BrowserLog> {
    const answer = await call(sessionId, "GET", "/log", null, signal, 1 << 20);
    const parsed = answer.status === 200 ? protocol.browserLogSchema.safeParse(safeJson(answer.text)) : null;
    if (!parsed?.success) throw new BrowserError("unreachable");
    return parsed.data;
}

/** Hands files to the page's file field that is waiting for them. */
export async function uploadToBrowser(
    sessionId: string,
    upload: protocol.BrowserUpload,
    signal: AbortSignal
): Promise<void> {
    const answer = await call(sessionId, "POST", "/upload", JSON.stringify({ ...upload, at: upload.at && protocol.pagePoint(upload.at) }), signal, 1024);
    if (answer.status !== 200) throw new BrowserError(inputFailure(answer.status, answer.text));
}

/** One file the page downloaded, streamed out of the container. */
export async function openBrowserDownload(
    sessionId: string,
    id: string,
    signal: AbortSignal
): Promise<{ stream: ReadableStream<Uint8Array>; size: string; name: string }> {
    const sent = await requestSession(sessionId, protocol.BROWSER_STREAM_PORT, {
        method: "GET",
        path: `/download?id=${encodeURIComponent(id)}`,
        headers: headers(sessionId),
        body: null,
        signal
    }).catch((error: unknown) => {
        throw new BrowserError(failureOf(error));
    });
    if (sent.response.statusCode !== 200) {
        sent.response.resume();
        throw new BrowserError("gone");
    }
    return {
        stream: Readable.toWeb(sent.response) as ReadableStream<Uint8Array>,
        size: String(sent.response.headers["content-length"] ?? ""),
        // Already percent-encoded by the container; anything else is dropped.
        name: String(sent.response.headers["x-file-name"] ?? "").replace(/[^A-Za-z0-9%._~!*()-]/g, "") || "download"
    };
}

function safeJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

/** Relays one input event from the person, mapped to CDP here. */
export async function sendBrowserInput(
    sessionId: string,
    input: protocol.BrowserInput,
    signal: AbortSignal
): Promise<unknown> {
    const commands = protocol.inputToCdp(input);
    if (!commands) throw new BrowserError("refused");
    const answer = await call(sessionId, "POST", "/input", JSON.stringify({ commands }), signal, 1 << 18);
    if (answer.status !== 200) throw new BrowserError(inputFailure(answer.status, answer.text));
    return (safeJson(answer.text) as { result?: unknown } | null)?.result ?? null;
}

/** What the container's answer to an input means for the person. */
export function inputFailure(status: number, body: string): BrowserFailure {
    if (status === 409 && body.includes("agent-driving")) return "agentDriving";
    if (status === 409) return "noBrowser";
    if (status === 400) return "refused";
    return "unreachable";
}

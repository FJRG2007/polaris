/**
 * One request of a shared link, answered from the session's server
 * (`machine/share.ts` decides whether the link opens).
 *
 * Stricter than the owner's preview (`session-preview`):
 *
 * - Only a short list of the visitor's headers goes in, so no cookie, no
 *   credential and nothing Polaris's edge stamped reaches the app.
 * - The app may have been served under the owner's preview address, which is a
 *   capability to every port of the session. It is rewritten to the shared
 *   address everywhere in the answer, so a visitor never reads it. That is why
 *   the body is asked for uncompressed and never in parts.
 * - A machine its person paused stays paused.
 *
 * Server-only.
 */

import { machineDb } from "./machine/db";
import * as preview from "./session-preview";
import { wakeForVisit } from "./machine/visit";
import { Readable, Transform } from "node:stream";
import { previewBase } from "./session-preview-link";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

const FORWARDED = [
    "accept",
    "accept-language",
    "cache-control",
    "content-length",
    "content-type",
    "if-modified-since",
    "if-none-match",
    "user-agent",
    "x-requested-with"
];

/** Like the owner's, without letting a window it opens out of the sandbox. */
export const SHARED_SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";

export function sharedRequestHeaders(incoming: Headers, port: number): Record<string, string> {
    const out: Record<string, string> = {};
    for (const name of FORWARDED) {
        const value = incoming.get(name);
        if (value !== null) out[name] = value;
    }
    out.host = `localhost:${port}`;
    out["accept-encoding"] = "identity";
    return out;
}

const signatureOf = (ownerPrefix: string) => ownerPrefix.split("/").at(-2)!;

/**
 * Replace the owner's address with the shared one: the port's base becomes the
 * shared prefix, and any other appearance of the signature is blanked.
 */
export function hideOwner(text: string, ownerPrefix: string, sharedPrefix: string): string {
    return text.replaceAll(ownerPrefix, sharedPrefix).replaceAll(signatureOf(ownerPrefix), "shared");
}

/** How much of the end of `text` could be the start of `needle`. */
function startedBy(text: string, needle: string): number {
    for (let size = Math.min(needle.length - 1, text.length); size > 0; size -= 1)
        if (text.endsWith(needle.slice(0, size))) return size;
    return 0;
}

/** `hideOwner` over a stream. Only an end that may be the start of a match waits
 *  for the next chunk, so a live answer is not held up. Bytes are read as
 *  latin1, which keeps them. */
export function hidingStream(ownerPrefix: string, sharedPrefix: string): Transform {
    const needles = [ownerPrefix, signatureOf(ownerPrefix)];
    let held = "";
    return new Transform({
        transform(chunk: Buffer, _encoding, done) {
            const text = held + chunk.toString("latin1");
            let cut = text.length - Math.max(...needles.map((needle) => startedBy(text, needle)));
            // A match across the cut is held whole. Longest first: moving the
            // cut before it also moves it before the signature inside it.
            for (const needle of needles) {
                const at = text.indexOf(needle, Math.max(0, cut - needle.length + 1));
                if (at !== -1 && at < cut) cut = at;
            }
            held = text.slice(cut);
            done(null, Buffer.from(hideOwner(text.slice(0, cut), ownerPrefix, sharedPrefix), "latin1"));
        },
        flush(done) {
            done(null, Buffer.from(hideOwner(held, ownerPrefix, sharedPrefix), "latin1"));
        }
    });
}

const DECODERS: Record<string, () => Transform> = {
    gzip: createGunzip,
    br: createBrotliDecompress,
    deflate: createInflate
};

/** Resume a machine that paused for being idle; false when its person paused it. */
async function awake(sessionId: string, now: number): Promise<boolean> {
    const row = await machineDb().agentMachine?.findUnique({ where: { sessionId } });
    if (row?.pausedAt && row.pausedBy === "person") return false;
    await wakeForVisit(sessionId, now);
    return true;
}

const modes = new Map<string, { mode: preview.Mode; at: number }>();
const MODE_TTL_MS = 2 * 60_000;
const MODES_MOST = 2_000;

export interface SharedRequest {
    readonly sessionId: string;
    readonly port: number;
    /** The link's own address up to the port's root, grant included. */
    readonly prefix: string;
    readonly pathname: string;
    readonly search: string;
    readonly method: string;
    readonly headers: Headers;
    readonly body: ReadableStream<Uint8Array> | null;
    readonly signal: AbortSignal;
}

export async function proxyShared(input: SharedRequest, now = Date.now()): Promise<Response | "paused"> {
    // A session paused by its person is not looked into, let alone resumed.
    if (!(await awake(input.sessionId, now))) return "paused";
    const owner = `${previewBase(input.sessionId)}/${input.port}`;
    const rest = input.pathname.slice(input.prefix.length) || "/";
    const safe = input.method === "GET" || input.method === "HEAD";
    const key = `${input.sessionId}:${input.port}`;
    const held = modes.get(key);
    const known = held && now - held.at <= MODE_TTL_MS ? held.mode : undefined;
    const attempt = (mode: preview.Mode) =>
        preview.requestSession(
            input.sessionId,
            input.port,
            {
                method: input.method,
                path: `${mode === "full" ? owner : ""}${rest}${input.search}`,
                headers: sharedRequestHeaders(input.headers, input.port),
                body: !safe && input.body ? Readable.fromWeb(input.body as never) : null,
                signal: input.signal
            },
            now,
            false
        );

    let mode: preview.Mode = known ?? "root";
    let sent = await attempt(mode);
    // Asked only of a server not yet known, and only for a read.
    if (!known && safe) {
        if (sent.response.statusCode === 404) {
            sent.response.resume();
            sent.done();
            mode = "full";
            sent = await attempt(mode);
        }
        if (mode === "root" || sent.response.statusCode !== 404) {
            if (modes.size >= MODES_MOST) modes.delete(modes.keys().next().value!);
            modes.set(key, { mode, at: now });
        }
    }

    const { response } = sent;
    const status = response.statusCode ?? 502;
    const encoding = String(response.headers["content-encoding"] ?? "identity").toLowerCase();
    const bodyless = input.method === "HEAD" || status === 204 || status === 304;
    const decoder = DECODERS[encoding];
    // What cannot be read cannot be rewritten, so it is not passed on.
    if (!bodyless && encoding !== "identity" && !decoder) {
        response.destroy();
        sent.done();
        throw new preview.PreviewError("unreachable");
    }

    // "full", so a path already under the shared prefix is left as it is.
    const location = response.headers.location;
    const out = preview.downstreamHeaders(
        { ...response.headers, ...(location ? { location: hideOwner(location, owner, input.prefix) } : {}) },
        input.prefix,
        "full"
    );
    for (const [name, value] of [...out]) out.set(name, hideOwner(value, owner, input.prefix));
    for (const name of ["content-length", "content-encoding", "accept-ranges", "etag"]) out.delete(name);
    out.set("content-security-policy", SHARED_SANDBOX);
    out.set("cache-control", "private, no-store");

    let body: ReadableStream<Uint8Array> | null = null;
    if (bodyless) {
        response.resume();
        sent.done();
    } else {
        const hiding = hidingStream(owner, input.prefix);
        const source: Readable = decoder ? response.pipe(decoder()) : response;
        source.once("error", (error) => hiding.destroy(error));
        if (source !== response) response.once("error", (error) => hiding.destroy(error));
        body = Readable.toWeb(source.pipe(hiding)) as ReadableStream<Uint8Array>;
    }
    return new Response(body, { status, statusText: response.statusMessage, headers: out });
}

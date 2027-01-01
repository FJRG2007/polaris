/**
 * Talking to a Polaris: one request, one schema, one sentence when it fails.
 *
 * The token travels in the Authorization header and nowhere else - never in a
 * URL, never in a message. Certificates are verified (Node's default); on the
 * same Polaris's local addresses the chain must end in the local CA it published
 * over its usual address (`pinned-fetch.ts`). A Polaris on another private CA is
 * trusted by pointing `NODE_EXTRA_CA_CERTS` at it, which is said in the error
 * rather than offered as a switch that turns verification off.
 */

import type { z } from "zod";
import { CliError } from "./errors.js";
import { userAgent } from "./version.js";
import { refusalSchema } from "./schemas.js";
import { performance } from "node:perf_hooks";
import { mark, timing } from "./timing.js";
import { PROTOCOL_HEADER, compatibilityProblem } from "./compat.js";
import {
    createFailover,
    readInstance,
    refusedWords,
    USING_LOCAL_WORDS,
    type Failover
} from "../../core/src/instance-fallback.js";
import { pinnedFetch } from "../../core/src/pinned-fetch.js";

export interface Connection {
    /** The Polaris address, without a trailing slash. */
    readonly url: string;
    /** Null for the requests that come before signing in. */
    readonly token: string | null;
    /** The instance learned at login, which lets a request reach the same
     *  Polaris on its local address when `url` does not answer. */
    readonly instance?: unknown;
}

/** One failover per address and process: the CLI runs one command and exits. */
const failovers = new Map<string, Failover>();
let toldLocal = false;

function failoverFor(connection: Connection, doFetch: Fetch, timeoutMs: number): Failover | null {
    const instance = readInstance(connection.instance);
    if (!instance) return null;
    const key = [connection.url, instance.id, instance.publicKey, ...instance.addresses].join(" ");
    let failover = failovers.get(key);
    if (!failover) {
        // Its local addresses answer with the instance's own CA, accepted only
        // when the chain ends in the one learned over the usual address.
        const pinned = pinnedFetch(connection.url, instance, doFetch);
        failover = createFailover({ primary: connection.url, instance, fetch: pinned, timeoutMs });
        failovers.set(key, failover);
    }
    return failover;
}

/** Why the local addresses did not help either, in words, when they did not. */
function alternateWords(failover: Failover | null): string {
    if (!failover) return "";
    const { refused, untrusted } = failover.status();
    const parts = refused.map(refusedWords);
    if (untrusted.length > 0) {
        parts.push(
            "Your local network address uses Polaris's own certificate, which this computer does not trust yet."
        );
    }
    return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

export type Fetch = typeof fetch;

export interface CallOptions {
    readonly body?: unknown;
    /** A body that is not JSON, with the headers that describe it. */
    readonly raw?: { readonly body: Uint8Array<ArrayBuffer>; readonly headers: Readonly<Record<string, string>> };
    readonly fetch?: Fetch;
    readonly timeoutMs?: number;
}

/** Why a request never got an answer, in words, from the error Node threw. */
export function unreachableReason(caught: unknown): string {
    const cause = (caught as { cause?: { code?: string } } | null)?.cause;
    const code = cause?.code ?? (caught as { code?: string } | null)?.code ?? "";
    const name = (caught as { name?: string } | null)?.name ?? "";
    if (
        name === "TimeoutError" ||
        name === "AbortError" ||
        code === "ETIMEDOUT" ||
        code === "UND_ERR_CONNECT_TIMEOUT"
    ) {
        return "it did not answer in time";
    }
    if (code === "ECONNREFUSED") return "nothing is answering at that address";
    // The fetch standard's blocked ports (1, 21, 25...), refused before any
    // connection is tried. Only a mistyped port lands here.
    if ((cause as { message?: string } | undefined)?.message === "bad port") {
        return "that port is one Node refuses to connect to; use the port Polaris answers on";
    }
    if (code === "ENOTFOUND" || code === "EAI_AGAIN")
        return "that name does not resolve from this computer";
    if (code === "ECONNRESET") return "the connection was cut off";
    if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) {
        return "its certificate is not trusted by this computer (for a private CA, set NODE_EXTRA_CA_CERTS to its certificate file)";
    }
    return "the connection failed";
}

/** The refusal a response carries, or null. */
async function refusalOf(
    response: Response
): Promise<{ error: string; requiredScope?: string } | null> {
    const parsed = refusalSchema.safeParse(await response.json().catch(() => null));
    return parsed.success ? parsed.data : null;
}

/** A refusal, as something to do about it. */
export function refusalMessage(
    url: string,
    status: number,
    refusal: { error: string; requiredScope?: string } | null
): string {
    if (status === 401) {
        // Said the same way whichever it was: signed out from Sessions or API
        // keys, locked to an address it was used away from, or simply expired.
        // The server does not say which, and the answer is the same.
        return `You were signed out from Polaris at ${url} (the sign-in was ended there, or it expired). Run plr login to sign in again.`;
    }
    if (status === 403) {
        const needs = refusal?.requiredScope
            ? ` (it needs the ${refusal.requiredScope} permission)`
            : "";
        return `This sign-in is not allowed to do that${needs}. Your account may not have access; ask an administrator, then run plr login again.`;
    }
    if (refusal?.error) return refusal.error;
    if (status === 404)
        return "Polaris does not have that. Check the name; plr project list lists what you can reach.";
    if (status >= 500) return `Polaris could not answer (HTTP ${status}). Try again in a moment.`;
    return `Polaris refused the request (HTTP ${status}).`;
}

/** A redirect, as the address to sign in to instead. */
export function redirectMessage(url: string, response: Response): string {
    const location = response.headers.get("location");
    let origin: string | null = null;
    try {
        origin = location ? new URL(location, url).origin : null;
    } catch {
        origin = null;
    }
    return origin && origin !== url
        ? `${url} sends requests on to ${origin}. Sign in with that address: plr login --url ${origin}`
        : `${url} answered with a redirect this CLI does not follow. Check the address.`;
}

/** The headers every request carries. */
function headers(connection: Connection, json: boolean): Record<string, string> {
    return {
        "user-agent": userAgent(),
        accept: "application/json",
        ...(json ? { "content-type": "application/json" } : {}),
        ...(connection.token ? { authorization: `Bearer ${connection.token}` } : {})
    };
}

/** Send a request and get the raw response, or a CliError that says why there
 *  was none. */
export async function send(
    connection: Connection,
    method: string,
    path: string,
    options: CallOptions = {}
): Promise<Response> {
    const doFetch = options.fetch ?? fetch;
    const startedAt = timing() ? performance.now() : 0;
    // Named without its query, which can carry a service's name.
    const label = `${method} ${path.split("?")[0]}`;
    let failover: Failover | null = null;
    try {
        const timeoutMs = options.timeoutMs ?? 30_000;
        failover = connection.token ? failoverFor(connection, doFetch, timeoutMs) : null;
        const init: RequestInit = {
            method,
            headers: { ...headers(connection, options.body !== undefined), ...options.raw?.headers },
            body: options.raw?.body ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
            // Not followed: a redirect would carry the token to wherever it
            // points. The address it names is reported instead, to sign in with.
            redirect: "manual"
        };
        const bodyTimeout = new AbortController();
        const response = failover
            ? await failover.request(path, { ...init, signal: bodyTimeout.signal })
            : await doFetch(`${connection.url}${path}`, {
                  ...init,
                  signal: AbortSignal.timeout(timeoutMs)
              });
        if (failover) {
            const deadline = AbortSignal.timeout(timeoutMs);
            deadline.addEventListener("abort", () => bodyTimeout.abort(deadline.reason), {
                once: true
            });
        }
        const status = failover?.status();
        if (status?.local && !toldLocal) {
            toldLocal = true;
            process.stderr.write(`${USING_LOCAL_WORDS} (${status.origin}).
`);
        }
        mark(`${label} ${response.status}`, startedAt);
        return response;
    } catch (caught) {
        mark(`${label} failed`, startedAt);
        throw new CliError(
            `Could not reach ${connection.url}: ${unreachableReason(caught)}.${alternateWords(failover)}`
        );
    }
}

/** Refuse an answer from a Polaris on a different API, in a sentence that
 *  names the command that brings the two back in step. */
export function requireCompatible(connection: Connection, response: Response): void {
    const mismatch = compatibilityProblem(connection.url, response.headers.get(PROTOCOL_HEADER));
    if (mismatch) throw new CliError(mismatch);
}

/**
 * One call: send it, refuse anything that is not a 2xx in words, and parse the
 * answer through `schema`.
 */
export async function call<Schema extends z.ZodTypeAny>(
    connection: Connection,
    method: string,
    path: string,
    schema: Schema,
    options: CallOptions = {}
): Promise<z.infer<Schema>> {
    return answer(connection, await send(connection, method, path, options), schema);
}

/** What `call` does with an answer it was sent: for a caller that looked at the
 *  status first (`send`) and wants the same refusals and parsing after. */
export async function answer<Schema extends z.ZodTypeAny>(
    connection: Connection,
    response: Response,
    schema: Schema
): Promise<z.infer<Schema>> {
    // First: a server on a different API can answer anything at all, and the
    // only useful thing to say then is how to get the two back in step.
    requireCompatible(connection, response);
    if (response.status >= 300 && response.status < 400)
        throw new CliError(redirectMessage(connection.url, response));
    if (!response.ok)
        throw new CliError(
            refusalMessage(connection.url, response.status, await refusalOf(response))
        );
    const parsed = schema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) {
        throw new CliError(
            `${connection.url} answered in a shape this CLI does not understand. Check that it is a Polaris address; if it is, run plr update.`
        );
    }
    return parsed.data;
}

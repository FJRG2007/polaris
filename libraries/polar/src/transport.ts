/**
 * One HTTP call to Polaris: the key, the address (and its older form), timeout,
 * cancellation and the retries that cannot bill a request twice.
 */

import { resolveAddress, redactAddress, type PolarAddress } from "./address.js";
import { PolarError, PolarTimeoutError, PolarUnavailableError, errorFor } from "./errors.js";

export interface TransportOptions {
    /** `https://api.example.com`, `https://example.com` or a full `.../v1`. Else `POLARIS_URL`. */
    baseUrl?: string;
    /** A Polaris API key. Else `POLAR_API_KEY`, then `POLARIS_API_KEY`. */
    apiKey?: string;
    fetch?: typeof fetch;
    /** How long one attempt may stay silent, in milliseconds. Default 120000. */
    timeoutMs?: number;
    /** Retries after a refusal that is safe to repeat. Default 2. */
    maxRetries?: number;
    /** Extra headers on every call. */
    headers?: Record<string, string>;
    /** A key in a web page can be read by anyone who opens it. */
    dangerouslyAllowBrowser?: boolean;
    /** For a route that takes no key: none is required or sent. */
    anonymous?: boolean;
}

export interface TransportRequest {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    /** Sent as JSON, unless it is a FormData, a Blob, a stream or bytes. */
    body?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal | undefined;
    timeoutMs?: number | undefined;
    /** Whether repeating the call changes nothing. Default: only for GET. */
    idempotent?: boolean;
}

export interface Opened {
    response: Response;
    /** Restart the silence timer: a stream calls it on every piece. */
    touch(): void;
    /** Stop the timer and let go of the caller's signal. Call once the body is read. */
    release(): void;
    /** What to throw for an error raised while reading the body. */
    failure(caught: unknown): unknown;
}

/** Longest `Retry-After` slept on; a longer one is the caller's to handle. */
const MOST_WAIT_S = 60;

const env = (name: string): string | undefined =>
    (globalThis as { process?: { env?: Record<string, string | undefined>; }; }).process?.env?.[name] || undefined;

const inBrowser = (): boolean => {
    const scope = globalThis as { window?: unknown; document?: unknown; };
    return scope.window !== undefined && scope.document !== undefined;
};

export function retryAfterOf(headers: Headers): number | undefined {
    const raw = headers.get("retry-after");
    if (!raw) return undefined;
    const seconds = Number(raw);
    if (Number.isFinite(seconds)) return Math.max(0, seconds);
    const at = Date.parse(raw);
    return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal?.reason);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

/** 0.5 s, 1 s, 2 s ... at most 8 s, with jitter. */
function backoff(retry: number): number {
    return Math.min(8000, 500 * 2 ** retry) * (0.75 + Math.random() / 4);
}

interface Refusal {
    message: string;
    type?: string;
    code?: string;
    /** Whether the body was the gateway's own envelope, not a missing page. */
    envelope: boolean;
}

async function refusalOf(response: Response): Promise<Refusal> {
    const body = (await response.json().catch(() => null)) as { error?: unknown; } | null;
    const error = body?.error;
    if (typeof error === "object" && error !== null) {
        const { message, type, code } = error as { message?: unknown; type?: unknown; code?: unknown; };
        return {
            message: typeof message === "string" ? message : `Polaris answered ${response.status}.`,
            ...(typeof type === "string" ? { type } : {}),
            ...(typeof code === "string" ? { code } : {}),
            envelope: typeof type === "string"
        };
    }
    return { message: typeof error === "string" ? error : `Polaris answered ${response.status}.`, envelope: false };
}

/** Where and as whom these options call, with the same refusals as a client. */
export function connectionOf(options: TransportOptions = {}): { address: PolarAddress; apiKey: string | undefined } {
    const url = options.baseUrl ?? env("POLARIS_URL");
    if (!url) throw new TypeError("Set baseUrl or POLARIS_URL to the address of your Polaris.");
    const address = resolveAddress(url);
    const apiKey = options.anonymous ? undefined : (options.apiKey ?? env("POLAR_API_KEY") ?? env("POLARIS_API_KEY"));
    if (apiKey && inBrowser() && !options.dangerouslyAllowBrowser) {
        throw new PolarError(
            "Refusing to use an API key in a browser, where every visitor can read it. Call Polaris from your server, or pass dangerouslyAllowBrowser: true."
        );
    }
    if (!apiKey && !options.anonymous && !inBrowser() && !/\/t\/[^/]+$/.test(address.base)) {
        throw new TypeError("Set apiKey, POLAR_API_KEY or POLARIS_API_KEY.");
    }
    return { address, apiKey };
}

export class Transport {
    readonly #key: string | undefined;
    readonly #address: PolarAddress;
    readonly #fetch: typeof fetch;
    readonly #headers: Record<string, string>;
    readonly #timeoutMs: number;
    readonly #maxRetries: number;
    #legacy = false;

    constructor(options: TransportOptions = {}) {
        const { address, apiKey } = connectionOf(options);
        this.#address = address;
        this.#key = apiKey;
        this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
        this.#headers = { ...options.headers };
        this.#timeoutMs = options.timeoutMs ?? 120_000;
        this.#maxRetries = options.maxRetries ?? 2;
    }

    /** The address calls go to, without any URL token. */
    get baseUrl(): string {
        return redactAddress(this.#legacy ? this.#address.legacy! : this.#address.base);
    }

    #redact(text: string): string {
        return redactAddress(this.#key ? text.split(this.#key).join("***") : text);
    }

    /** One attempt: its own timer, joined to the caller's signal. */
    async #attempt(url: string, request: TransportRequest): Promise<Opened> {
        const controller = new AbortController();
        const timeoutMs = request.timeoutMs ?? this.#timeoutMs;
        const outer = request.signal;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onAbort = () => controller.abort(outer?.reason);
        const touch = () => {
            clearTimeout(timer);
            timer = setTimeout(
                () => controller.abort(new PolarTimeoutError(`No answer from Polaris in ${timeoutMs} ms.`)),
                timeoutMs
            );
        };
        const release = () => {
            clearTimeout(timer);
            outer?.removeEventListener("abort", onAbort);
        };
        const failure = (caught: unknown): unknown => {
            if (controller.signal.aborted) return controller.signal.reason;
            if (caught instanceof PolarError) return caught;
            const code = (caught as { cause?: { code?: unknown; }; } | null)?.cause?.code;
            return new PolarUnavailableError(`Could not reach Polaris${typeof code === "string" ? ` (${code})` : ""}.`);
        };
        if (outer?.aborted) onAbort();
        else outer?.addEventListener("abort", onAbort, { once: true });
        touch();

        const body = request.body;
        const stream = typeof ReadableStream !== "undefined" && body instanceof ReadableStream;
        const raw =
            stream ||
            body instanceof Uint8Array ||
            (typeof Blob !== "undefined" && body instanceof Blob) ||
            (typeof FormData !== "undefined" && body instanceof FormData);
        const headers: Record<string, string> = { ...this.#headers, ...request.headers };
        if (this.#key) headers.authorization = `Bearer ${this.#key}`;
        if (body instanceof Uint8Array) headers["content-type"] ??= "application/octet-stream";
        else if (body !== undefined && !raw) headers["content-type"] = "application/json";
        try {
            const init: RequestInit = {
                method: request.method ?? "POST",
                headers,
                // A redirect would carry the key to wherever it points.
                redirect: "manual",
                signal: controller.signal
            };
            // A streamed upload is only accepted half duplex.
            if (stream) (init as RequestInit & { duplex: "half" }).duplex = "half";
            if (body !== undefined) init.body = (raw ? body : JSON.stringify(body)) as NonNullable<RequestInit["body"]>;
            const response = await this.#fetch(url, init);
            return { response, touch, release, failure };
        } catch (caught) {
            release();
            throw failure(caught);
        }
    }

    /** The answer to `path` (`chat/completions`, or `/api/...` from the origin), or the typed refusal. */
    async open(path: string, request: TransportRequest = {}): Promise<Opened> {
        const idempotent = request.idempotent ?? request.method === "GET";
        let legacy = this.#legacy;
        let retry = 0;
        for (;;) {
            const base = legacy ? this.#address.legacy! : this.#address.base;
            let opened: Opened;
            try {
                const url = path.startsWith("/") ? base.replace(/\/api\/v1$|(\/api)?\/polar\/v1$/, "") + path : `${base}/${path}`;
                opened = await this.#attempt(url, request);
            } catch (caught) {
                // The request may have arrived, so only a read is sent again.
                if (!(caught instanceof PolarUnavailableError) || !idempotent || retry >= this.#maxRetries) throw caught;
                await sleep(backoff(retry++), request.signal);
                continue;
            }
            const { response } = opened;
            if (response.ok) {
                this.#legacy = legacy;
                return opened;
            }
            if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
                opened.release();
                throw new PolarError("Polaris answered with a redirect. Check baseUrl.", { status: response.status });
            }
            const refusal = await refusalOf(response);
            opened.release();
            // A 404 that is not the gateway's own envelope is a server without this address.
            if (response.status === 404 && !refusal.envelope && !legacy && this.#address.legacy) {
                legacy = true;
                continue;
            }
            if (legacy && (response.status !== 404 || refusal.envelope)) this.#legacy = true;
            const retryAfter = retryAfterOf(response.headers);
            const error = errorFor(this.#redact(refusal.message), {
                status: response.status,
                ...(refusal.type ? { type: refusal.type } : {}),
                ...(refusal.code ? { code: refusal.code } : {}),
                ...(retryAfter === undefined ? {} : { retryAfter })
            });
            // 429, 503 and 529 say nothing ran, so even a POST is safe to send again.
            const safe = [429, 503, 529].includes(response.status) || (idempotent && response.status >= 500);
            if (!safe || retry >= this.#maxRetries || (retryAfter ?? 0) > MOST_WAIT_S) throw error;
            await sleep(retryAfter === undefined ? backoff(retry) : retryAfter * 1000, request.signal);
            retry += 1;
        }
    }

    /** `open`, with the body read as JSON. */
    async json<T>(path: string, request: TransportRequest = {}): Promise<{ data: T; headers: Headers; }> {
        const opened = await this.open(path, request);
        try {
            const data = (await opened.response.json()) as T;
            return { data, headers: opened.response.headers };
        } catch (caught) {
            if (caught instanceof SyntaxError) {
                throw new PolarUnavailableError("Polaris answered something that is not JSON. Check baseUrl.", {
                    status: opened.response.status
                });
            }
            throw opened.failure(caught);
        } finally {
            opened.release();
        }
    }

    /** `open`, with the body read whole as bytes. */
    async bytes(path: string, request: TransportRequest = {}): Promise<{ data: Uint8Array; headers: Headers; }> {
        const opened = await this.open(path, request);
        try {
            return { data: new Uint8Array(await opened.response.arrayBuffer()), headers: opened.response.headers };
        } catch (caught) {
            throw opened.failure(caught);
        } finally {
            opened.release();
        }
    }
}

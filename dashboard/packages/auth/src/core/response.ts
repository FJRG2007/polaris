/**
 * Turning what an endpoint returned into the response the browser gets, with
 * the rules every installed Polaris already answers by:
 *
 * - A plain object or array is JSON (`application/json`); a string is
 *   `text/plain`; `null` is the JSON `null`; nothing at all is an empty body
 *   still labelled JSON.
 * - An `AuthError` is its body as JSON under its status, the status written
 *   as given (`BAD_REQUEST`, or `400`) for the status text.
 * - `Set-Cookie` lines accumulate, one header each; every other header set
 *   twice keeps the last value. Request-only headers never reach a response.
 */

import { AuthError } from "./errors.js";

const REQUEST_ONLY_HEADERS = [
    "host",
    "user-agent",
    "referer",
    "from",
    "expect",
    "authorization",
    "proxy-authorization",
    "cookie",
    "origin",
    "accept-charset",
    "accept-encoding",
    "accept-language",
    "if-match",
    "if-none-match",
    "if-modified-since",
    "if-unmodified-since",
    "if-range",
    "range",
    "max-forwards",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "te",
    "upgrade",
    "trailer",
    "proxy-connection",
    "content-length"
];

function withoutRequestOnly(init: HeadersInit): Headers {
    const headers = new Headers(init);
    for (const name of REQUEST_ONLY_HEADERS) headers.delete(name);
    return headers;
}

/** Copy `source` onto `target`: cookies appended, everything else replaced. */
export function copyHeaders(target: Headers, source: HeadersInit | null | undefined): void {
    if (!source) return;
    new Headers(source).forEach((value, key) => {
        if (key === "set-cookie") target.append(key, value);
        else target.set(key, value);
    });
}

/** One header onto an accumulator: cookies appended, exposed names unioned, the rest replaced. */
export function mergeHeader(target: Headers, key: string, value: string): void {
    const name = key.toLowerCase();
    if (name === "set-cookie") {
        target.append(key, value);
        return;
    }
    if (name === "access-control-expose-headers") {
        const exposed = (target.get(key) ?? "")
            .split(",")
            .map((header) => header.trim())
            .filter(Boolean);
        for (const header of value.split(",").map((part) => part.trim())) {
            if (header && !exposed.some((item) => item.toLowerCase() === header.toLowerCase()))
                exposed.push(header);
        }
        target.set(key, exposed.join(", "));
        return;
    }
    target.set(key, value);
}

function serializable(value: object): boolean {
    if (Array.isArray(value)) return true;
    if ((value as { buffer?: unknown }).buffer) return false;
    return (
        (value.constructor !== undefined && value.constructor.name === "Object") ||
        typeof (value as { toJSON?: unknown }).toJSON === "function"
    );
}

/** JSON with big integers as text and a cycle named instead of thrown. */
function stringify(value: unknown): string {
    const parents = new WeakMap<object, unknown>();
    const ids = new WeakMap<object, number>();
    let next = 0;
    const isAncestor = (candidate: object, holder: unknown) => {
        let current: unknown = holder;
        while (current) {
            if (current === candidate) return true;
            current = parents.get(current as object);
        }
        return false;
    };
    return JSON.stringify(value, function (this: unknown, _key, entry: unknown) {
        if (typeof entry === "bigint") return entry.toString();
        if (typeof entry === "object" && entry !== null) {
            if (isAncestor(entry, this)) return `[Circular ref-${ids.get(entry)}]`;
            parents.set(entry, this);
            if (!ids.has(entry)) ids.set(entry, next++);
        }
        return entry;
    });
}

export interface ResponseInit {
    readonly headers?: HeadersInit | null;
    readonly status?: number;
    readonly statusText?: string;
}

export function toResponse(data: unknown, init?: ResponseInit): Response {
    if (data instanceof Response) {
        if (init?.headers) copyHeaders(data.headers, withoutRequestOnly(init.headers));
        return data;
    }
    if (data instanceof AuthError) {
        return toResponse(data.body, {
            status: init?.status ?? data.statusCode,
            statusText: data.status.toString(),
            headers: init?.headers || data.headers
        });
    }
    let body: unknown = data;
    const headers = withoutRequestOnly(init?.headers ?? {});
    if (!data) {
        if (data === null) body = JSON.stringify(null);
        headers.set("content-type", "application/json");
    } else if (typeof data === "string") {
        headers.set("Content-Type", "text/plain");
    } else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        headers.set("Content-Type", "application/octet-stream");
    } else if (data instanceof Blob) {
        headers.set("Content-Type", data.type || "application/octet-stream");
    } else if (data instanceof URLSearchParams) {
        headers.set("Content-Type", "application/x-www-form-urlencoded");
    } else if (data instanceof ReadableStream) {
        headers.set("Content-Type", "application/octet-stream");
    } else if (
        typeof data === "number" ||
        typeof data === "boolean" ||
        (typeof data === "object" && !(data instanceof FormData) && serializable(data))
    ) {
        body = stringify(data);
        headers.set("Content-Type", "application/json");
    }
    return new Response(body as BodyInit, {
        ...(init?.status === undefined ? {} : { status: init.status }),
        ...(init?.statusText === undefined ? {} : { statusText: init.statusText }),
        headers
    });
}

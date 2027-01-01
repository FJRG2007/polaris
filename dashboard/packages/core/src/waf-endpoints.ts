/**
 * The addresses a service is known to answer: written down by its owner or taken from
 * its own traffic, named with a label rules can use, and - when asked - the only ones
 * that get in.
 *
 * An address is a path whose changing parts are in braces (`/orders/{id}`), and one that
 * ends in `/*` covers everything under it. The list does not travel in the header each
 * request carries, because a service can have hundreds; it goes with the address lists
 * (`waf-intel.ts`), and the header only says which scopes' lists apply.
 *
 * Pure and I/O-free: the guard asks on every request, so a list is compiled once into a
 * tree and a lookup walks the path's own parts.
 */

import { z } from "zod";

/** Most addresses one service lists. */
export const WAF_ENDPOINTS_MAX = 500;
export const WAF_ENDPOINT_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
type Method = (typeof WAF_ENDPOINT_METHODS)[number];

const VARIABLE = /^\{[a-z][a-z0-9_-]{0,31}\}$/i;
const LITERAL = /^[^\s?#{}*/\\]+$/;

/** Whether this is an address as the list writes it. */
export function isEndpointPath(path: string): boolean {
    if (path === "/" || path === "/*") return true;
    if (!path.startsWith("/") || path.length > 300) return false;
    const parts = path.slice(1).split("/");
    return parts.every(
        (part, index) =>
            VARIABLE.test(part) ||
            (part === "*" && index === parts.length - 1) ||
            (LITERAL.test(part) && partOf(part) !== null)
    );
}

export const wafEndpointSchema = z.object({
    path: z
        .string()
        .trim()
        // `/orders` and `/orders/` are one address.
        .transform((path) => (path.length > 1 ? path.replace(/\/+$/, "") || "/" : path))
        .refine(isEndpointPath, "Write a path like /orders/{id}"),
    /** None named is all of them. */
    methods: z.array(z.enum(WAF_ENDPOINT_METHODS)).max(WAF_ENDPOINT_METHODS.length).default([]),
    /** What rules call it. Several addresses may share one. */
    label: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^(?:[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39})?$/u)
        .default("")
});
export type WafEndpoint = z.infer<typeof wafEndpointSchema>;

/** A part of a requested path as it is compared, or null when no address can hold it:
 *  an escaped slash or a step up would mean one thing here and another to the service. */
function partOf(raw: string): string | null {
    try {
        const part = decodeURIComponent(raw);
        return part === "" || part === "." || part === ".." || /[/\\\0]/.test(part) ? null : part;
    } catch {
        return null;
    }
}

function partsOf(path: string): string[] | null {
    const bare = path.replace(/\/$/, "");
    if (bare === "") return [];
    const parts: string[] = [];
    for (const raw of bare.slice(1).split("/")) {
        const part = partOf(raw);
        if (part === null) return null;
        parts.push(part);
    }
    return parts;
}

interface Node {
    readonly next: Map<string, Node>;
    any?: Node;
    readonly here: WafEndpoint[];
    readonly below: WafEndpoint[];
}
const node = (): Node => ({ next: new Map(), here: [], below: [] });

export interface EndpointMatch {
    /** Whether the address is on the list and takes this method. */
    readonly known: boolean;
    /** The label of the closest match, or an empty string. */
    readonly label: string;
}

export interface EndpointIndex {
    match(method: string | null | undefined, path: string | null | undefined): EndpointMatch;
}

const NOWHERE: EndpointMatch = { known: false, label: "" };

/** Whether an address takes a method. One that answers GET answers HEAD, and a browser
 *  asks with OPTIONS before it uses any of them. */
function takes(endpoint: WafEndpoint, method: string): boolean {
    if (endpoint.methods.length === 0 || method === "OPTIONS") return true;
    return (
        endpoint.methods.includes(method as Method) ||
        (method === "HEAD" && endpoint.methods.includes("GET"))
    );
}

export function compileEndpoints(endpoints: readonly WafEndpoint[]): EndpointIndex {
    const root = node();
    for (const endpoint of endpoints) {
        if (!isEndpointPath(endpoint.path)) continue;
        let at = root;
        let below = false;
        for (const raw of endpoint.path.split("/").filter(Boolean)) {
            if (raw === "*") {
                below = true;
                break;
            }
            if (VARIABLE.test(raw)) {
                at = at.any ??= node();
                continue;
            }
            const part = partOf(raw)!;
            const next = at.next.get(part) ?? node();
            at.next.set(part, next);
            at = next;
        }
        (below ? at.below : at.here).push(endpoint);
    }
    return {
        match(method, path) {
            const parts = path ? partsOf(path) : null;
            if (!parts) return NOWHERE;
            const asked = (method ?? "GET").toUpperCase();
            // The closest first: a part written out, then a changing one, then everything
            // under an address.
            const walk = (at: Node, depth: number): WafEndpoint | null => {
                if (depth === parts.length) {
                    const here = at.here.find((endpoint) => takes(endpoint, asked));
                    if (here) return here;
                } else {
                    const next = at.next.get(parts[depth]!);
                    const deeper =
                        (next && walk(next, depth + 1)) ?? (at.any && walk(at.any, depth + 1));
                    if (deeper) return deeper;
                }
                return at.below.find((endpoint) => takes(endpoint, asked)) ?? null;
            };
            const found = walk(root, 0);
            return found ? { known: true, label: found.label } : NOWHERE;
        }
    };
}

const ALWAYS = new Set(["/favicon.ico", "/robots.txt"]);

/** Addresses that are not the service's own to list: the ones browsers, crawlers and
 *  certificate authorities ask every site for, and the ones the edge answers itself. */
export function endpointAlwaysOpen(path: string | null | undefined): boolean {
    if (!path || !partsOf(path)) return false;
    return (
        ALWAYS.has(path) ||
        path.startsWith("/.well-known/") ||
        path.startsWith("/edge/") ||
        path.startsWith("/__polaris/")
    );
}

/* -------------------------------------------------------------------------- */
/* From traffic                                                                */
/* -------------------------------------------------------------------------- */

export interface SeenRequest {
    readonly method: string;
    readonly path: string;
    readonly status: number;
}

export interface SuggestedEndpoint {
    readonly path: string;
    readonly methods: Method[];
    /** Requests seen on it. */
    readonly requests: number;
}

/** A number, a UUID, a hash, or one of the ids databases make up. */
const ID_PART =
    /^(?:\d+|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[0-9a-f]{16,}|(?=[a-z_-]*\d)[a-z0-9_-]{20,})$/i;
/** A file a page loads. Their names change with every build. */
const FILE_PART = /\.(?:js|mjs|css|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|wasm|mp4|webm)$/i;
/** More different values than this in one place, and the place holds a value. */
const SIBLINGS_MAX = 25;

/**
 * The addresses a service's traffic says it has and the list does not, most asked for
 * first. Only answers that worked count: a scanner asks for thousands that do not exist.
 */
export function suggestEndpoints(
    seen: Iterable<SeenRequest>,
    listed: readonly WafEndpoint[] = []
): SuggestedEndpoint[] {
    const index = compileEndpoints(listed);
    const rows: { parts: string[]; method: Method; requests: number }[] = [];
    const byKey = new Map<string, (typeof rows)[number]>();
    for (const { method: raw, path: full, status } of seen) {
        if (status < 200 || status >= 400) continue;
        const method = raw.toUpperCase();
        if (!(WAF_ENDPOINT_METHODS as readonly string[]).includes(method)) continue;
        const path = full.split(/[?#]/, 1)[0]!;
        if (endpointAlwaysOpen(path) || index.match(method, path).known) continue;
        const parts = partsOf(path);
        if (!parts) continue;
        const shape = shapeOf(parts);
        if (!shape) continue;
        const key = `${method} ${shape.join("/")}`;
        const held = byKey.get(key);
        if (held) held.requests += 1;
        else {
            const row = { parts: shape, method: method as Method, requests: 1 };
            byKey.set(key, row);
            rows.push(row);
        }
    }

    // A place in the address with too many different values is one that changes, even
    // when the values are names: `/products/red-shoes`, `/products/blue-hat`...
    for (let depth = 0; rows.some((row) => row.parts.length > depth); depth++) {
        const values = new Map<string, Set<string>>();
        for (const { parts } of rows) {
            if (parts.length <= depth || !LITERAL.test(parts[depth]!)) continue;
            const parent = parts.slice(0, depth).join("/");
            const held = values.get(parent) ?? new Set();
            values.set(parent, held.add(parts[depth]!));
        }
        for (const { parts } of rows) {
            if (parts.length <= depth || !LITERAL.test(parts[depth]!)) continue;
            const parent = parts.slice(0, depth).join("/");
            // Never the first part: a site with many pages at its root would come out as
            // one address that lets anything in.
            if (depth > 0 && values.get(parent)!.size > SIBLINGS_MAX) parts[depth] = "{name}";
        }
    }

    const found = new Map<string, { methods: Set<Method>; requests: number }>();
    for (const { parts, method, requests } of rows) {
        const path = `/${parts.join("/")}`;
        const held = found.get(path) ?? { methods: new Set(), requests: 0 };
        held.methods.add(method);
        held.requests += requests;
        found.set(path, held);
    }
    return [...found]
        .map(([path, { methods, requests }]) => ({
            path,
            methods: WAF_ENDPOINT_METHODS.filter((method) => methods.has(method)),
            requests
        }))
        .sort((one, other) => other.requests - one.requests || one.path.localeCompare(other.path));
}

/** A requested path as an address: ids become a changing part, and a file inside a folder
 *  stands for the folder. Null when it cannot be written as one. */
function shapeOf(parts: readonly string[]): string[] | null {
    if (parts.length > 1 && FILE_PART.test(parts.at(-1)!)) {
        const folder = parts.slice(0, Math.min(parts.length - 1, 2)).map(writePart);
        return folder.includes(null) ? null : [...(folder as string[]), "*"];
    }
    const shape = parts.map(writePart);
    return shape.includes(null) ? null : (shape as string[]);
}

function writePart(part: string): string | null {
    if (ID_PART.test(part)) return "{id}";
    const written = encodeURI(part).replace(/[?#]/g, encodeURIComponent);
    return LITERAL.test(written) ? written : "{name}";
}

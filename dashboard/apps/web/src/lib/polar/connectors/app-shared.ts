/**
 * MCP Apps: a connector's tool that answers with a page of its own, drawn in
 * the chat under the step that called it (the "io.modelcontextprotocol/ui"
 * extension, 2026-01-26).
 *
 * The page is somebody else's code. It runs in a frame with an opaque origin,
 * so it reaches no cookie, no storage and nothing of Polaris, under a
 * Content-Security-Policy built here from the addresses its server declared:
 * an address it did not declare, or one that does not read as a plain origin,
 * is not reachable. All it can do is post JSON-RPC messages, and each one is
 * parsed here before anything acts on it.
 *
 * Pure, and shared by the server, the chat and the tests.
 */

import { z } from "zod";

/** The extension, and the only kind of page it has so far. */
export const APP_EXTENSION = "io.modelcontextprotocol/ui";
export const APP_MIME = "text/html;profile=mcp-app";
export const APP_PROTOCOL = "2026-01-26";

/** A page, in characters: whole applications ship as one bundled file. */
export const APP_HTML_MAX = 4_000_000;
/** A tool's answer kept with the chat for its page, serialized. */
export const APP_RESULT_MAX = 64_000;
/** What a page may leave for the model's next turn, in characters. */
export const APP_NOTE_MAX = 8_000;
/** Pages whose note goes with one message, newest last. */
export const APP_NOTES_MOST = 5;
/** Origins read from one list a server declares. */
const DOMAINS_MOST = 30;

/** What a tool says about its page, kept with the connector's tool list. */
export const toolAppSchema = z.object({
    /** Its page's `ui://` address; null for a tool with none. */
    uri: z
        .string()
        .max(1000)
        .regex(/^ui:\/\/\S+$/)
        .nullable(),
    /** Whether the model is offered it. */
    model: z.boolean(),
    /** Whether a page of the same server may call it. */
    app: z.boolean()
});
export type ToolApp = z.infer<typeof toolAppSchema>;

const record = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;

/** A listed tool's `_meta`, read total: nothing said is a plain tool. */
export function toolAppOf(meta: unknown): ToolApp {
    const all = record(meta);
    const ui = record(all?.ui);
    const uri = toolAppSchema.shape.uri.safeParse(ui?.resourceUri ?? all?.["ui/resourceUri"]);
    const seen: unknown[] = Array.isArray(ui?.visibility) ? ui.visibility : ["model", "app"];
    return {
        uri: uri.success ? uri.data : null,
        model: seen.includes("model"),
        app: seen.includes("app")
    };
}

/** What a tool's answer carries for its page, beside the text the model reads. */
const appCallSchema = z.object({
    connector: z.string().uuid(),
    /** The connector's own name, for the line that says whose page it is. */
    name: z.string().max(200),
    tool: z.string().min(1).max(128),
    uri: z.string().startsWith("ui://").max(1000),
    result: z.record(z.string(), z.unknown())
});
export type AppCall = z.infer<typeof appCallSchema>;

/** The page a finished tool call is drawn with, or null. */
export function appCallOf(output: unknown): AppCall | null {
    const parsed = appCallSchema.safeParse(record(output)?.app);
    return parsed.success ? parsed.data : null;
}

/** A `tools/call` answer as its page is given it, or null when it is too big to keep. */
export function appResultOf(raw: unknown): Record<string, unknown> | null {
    const all = record(raw);
    if (!all) return null;
    const result: Record<string, unknown> = {
        content: Array.isArray(all.content) ? all.content : []
    };
    for (const key of ["structuredContent", "_meta", "isError"]) {
        if (all[key] !== undefined) result[key] = all[key];
    }
    try {
        return JSON.stringify(result).length <= APP_RESULT_MAX ? result : null;
    } catch {
        return null;
    }
}

/** A tool's answer without what only its page reads. */
export function withoutApp(output: unknown): unknown {
    const all = record(output);
    if (!all || !("app" in all)) return output;
    const { app: _page, ...rest } = all;
    return rest;
}

/** A plain origin, with a wildcard only as its first label. Anything else
 *  could close the policy it is written into, and is dropped. */
const ORIGIN =
    /^(?:https|wss):\/\/(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d{1,5})?$/i;

export interface AppCsp {
    connectDomains: string[];
    resourceDomains: string[];
}

function origins(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .slice(0, DOMAINS_MOST)
        .filter((one): one is string => typeof one === "string" && one.length <= 300)
        .map((one) => one.trim().replace(/\/$/, ""))
        .filter((one) => ORIGIN.test(one));
}

export interface AppPage {
    html: string;
    csp: AppCsp;
    /** Null when the page does not say. */
    border: boolean | null;
    clipboard: boolean;
}

function decoded(base64: string): string | null {
    try {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        return new TextDecoder().decode(bytes);
    } catch {
        return null;
    }
}

/** A `resources/read` answer as the page to draw, or null when it is not one. */
export function appPageOf(raw: unknown, uri: string): AppPage | null {
    const contents = record(raw)?.contents;
    if (!Array.isArray(contents)) return null;
    const entry = contents.map(record).find((one) => one?.uri === uri) ?? record(contents[0]);
    if (!entry || typeof entry.mimeType !== "string") return null;
    if (entry.mimeType.replace(/\s+/g, "").toLowerCase() !== APP_MIME) return null;
    const html =
        typeof entry.text === "string"
            ? entry.text
            : typeof entry.blob === "string"
              ? decoded(entry.blob)
              : null;
    if (!html || html.length > APP_HTML_MAX) return null;
    const ui = record(record(entry._meta)?.ui);
    const csp = record(ui?.csp);
    return {
        html,
        csp: {
            connectDomains: origins(csp?.connectDomains),
            resourceDomains: origins(csp?.resourceDomains)
        },
        border: typeof ui?.prefersBorder === "boolean" ? ui.prefersBorder : null,
        clipboard: record(record(ui?.permissions)?.clipboardWrite) !== null
    };
}

/** The policy a page runs under. `'self'` is left out on purpose: here it
 *  could only ever mean Polaris. */
export function appPolicy(csp: AppCsp): string {
    const resources = csp.resourceDomains.filter((one) => /^https:/i.test(one)).join(" ");
    return [
        "default-src 'none'",
        `script-src 'unsafe-inline' blob: ${resources}`,
        `style-src 'unsafe-inline' ${resources}`,
        `img-src data: blob: ${resources}`,
        `font-src data: ${resources}`,
        `media-src data: blob: ${resources}`,
        "worker-src blob:",
        `connect-src ${csp.connectDomains.join(" ") || "'none'"}`,
        "frame-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'"
    ]
        .map((line) => line.trim())
        .join("; ");
}

/** The page as its frame is given it: the policy first, before any byte of it. */
export function appDocument(page: Pick<AppPage, "html" | "csp">): string {
    return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${appPolicy(page.csp)}">${page.html}`;
}

const requestSchema = z.object({
    jsonrpc: z.literal("2.0"),
    id: z.union([z.string().max(200), z.number()]),
    method: z.string().max(100),
    params: z.record(z.string(), z.unknown()).default({})
});
const noticeSchema = requestSchema.omit({ id: true });

export type AppRequest = z.infer<typeof requestSchema>;
export type AppNotice = z.infer<typeof noticeSchema>;

/** A message from a page, or null for one that does not read as one. */
export function readAppMessage(
    data: unknown
): { request: AppRequest } | { notice: AppNotice } | null {
    const all = record(data);
    if (!all || typeof all.method !== "string") return null;
    if ("id" in all) {
        const parsed = requestSchema.safeParse(all);
        return parsed.success ? { request: parsed.data } : null;
    }
    const parsed = noticeSchema.safeParse(all);
    return parsed.success ? { notice: parsed.data } : null;
}

const textBlock = z.object({ type: z.literal("text"), text: z.string() });

/** What `ui/message` asks to send, or null: one block, or a list of them. */
export function appMessageText(params: Record<string, unknown>): string | null {
    const blocks = Array.isArray(params.content) ? params.content : [params.content];
    const text = blocks
        .flatMap((block) => {
            const parsed = textBlock.safeParse(block);
            return parsed.success ? [parsed.data.text] : [];
        })
        .join("\n")
        .trim();
    return text ? text.slice(0, APP_NOTE_MAX) : null;
}

/** What `ui/update-model-context` leaves for the model; "" clears it. */
export function appContextText(params: Record<string, unknown>): string {
    const structured = record(params.structuredContent);
    return [appMessageText(params), structured ? JSON.stringify(structured) : null]
        .filter(Boolean)
        .join("\n")
        .slice(0, APP_NOTE_MAX);
}

/** A link a page may open: a web address and nothing else. */
export function appLink(params: Record<string, unknown>): string | null {
    if (typeof params.url !== "string" || params.url.length > 4000) return null;
    try {
        const url = new URL(params.url);
        return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch {
        return null;
    }
}

/** What the chat sends with a message for the pages in it. */
export const appNotesSchema = z
    .array(z.object({ connector: z.string().max(200), text: z.string().max(APP_NOTE_MAX) }))
    .max(APP_NOTES_MOST)
    .default([]);
export type AppNote = z.infer<typeof appNotesSchema>[number];

/** What a page asks its own server for, through Polaris. */
export const appRequestSchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("open"), uri: z.string().startsWith("ui://").max(1000) }).strict(),
    z.object({ op: z.literal("read"), uri: z.string().min(1).max(1000) }).strict(),
    z
        .object({
            op: z.literal("call"),
            tool: z.string().min(1).max(128),
            input: z.record(z.string(), z.unknown()).default({}),
            /** The person pressed "Run it" for this very call. */
            approved: z.boolean().default(false)
        })
        .strict()
]);

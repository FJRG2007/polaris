/**
 * A connector's prompts and resources, read defensively: everything here is
 * somebody else's server answering, so each entry is checked on its own (one
 * bad one is left out, not the whole list), every string is capped, paging
 * stops on a budget, and content is cut with a note saying it was.
 *
 * Pure: the client calls are handed in (`session.ts`).
 */

import { z } from "zod";

/** Pages of one list read before it is taken as it is. */
export const CONTEXT_PAGES = 5;
/** Entries of one list kept. */
export const CONTEXT_ITEMS = 200;
/** Characters of one prompt or resource handed to a model. */
export const CONTEXT_TEXT_MAX = 20_000;
const ARGS_MOST = 12;

export interface ConnectorPrompt {
    name: string;
    title: string;
    description: string;
    args: { name: string; description: string; required: boolean }[];
}

export interface ConnectorResource {
    /** A resource's address, or a template's with its `{placeholders}`. */
    uri: string;
    name: string;
    description: string;
    /** The placeholders to fill, empty for a plain resource. */
    variables: string[];
}

const text = (most: number) =>
    z
        .string()
        .catch("")
        .transform((value) => value.replace(/\s+/g, " ").trim().slice(0, most));

const promptSchema = z.object({
    name: z.string().min(1).max(200),
    title: text(120),
    description: text(300),
    arguments: z
        .array(z.unknown())
        .catch([])
        .transform((list) =>
            list.slice(0, ARGS_MOST).flatMap((entry) => {
                const parsed = z
                    .object({
                        name: z.string().min(1).max(200),
                        description: text(200),
                        required: z.boolean().catch(false)
                    })
                    .safeParse(entry);
                return parsed.success ? [parsed.data] : [];
            })
        )
});

const resourceSchema = z.object({
    uri: z.string().min(1).max(2000),
    name: text(160),
    title: text(160),
    description: text(300)
});

const templateSchema = resourceSchema
    .omit({ uri: true })
    .extend({ uriTemplate: z.string().min(1).max(2000) });

/** Reads every page of a list method, within the page and entry budgets. */
export async function readPages(
    page: (cursor: string | undefined) => Promise<unknown>,
    key: string
): Promise<unknown[]> {
    const found: unknown[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let count = 0; count < CONTEXT_PAGES && found.length < CONTEXT_ITEMS; count++) {
        const answer = (await page(cursor)) as Record<string, unknown> | null;
        const list = answer?.[key];
        if (!Array.isArray(list)) break;
        found.push(...list.slice(0, CONTEXT_ITEMS - found.length));
        const next = answer?.nextCursor;
        // A server that hands back a cursor it already gave would loop.
        if (typeof next !== "string" || !next || seen.has(next)) break;
        seen.add(next);
        cursor = next;
    }
    return found;
}

export function toPrompts(list: readonly unknown[]): ConnectorPrompt[] {
    return list.flatMap((entry) => {
        const parsed = promptSchema.safeParse(entry);
        if (!parsed.success) return [];
        const { name, title, description, arguments: args } = parsed.data;
        return [{ name, title: title || name, description, args }];
    });
}

/** The `{name}` placeholders of a URI template (RFC 6570, simple forms). */
export function templateVariables(template: string): string[] {
    const names = [...template.matchAll(/\{[+#./;?&]?([^{}]+)\}/g)].flatMap((match) =>
        match[1]!.split(",").map((name) => name.replace(/[*]|:\d+$/g, "").trim())
    );
    return [...new Set(names.filter(Boolean))].slice(0, ARGS_MOST);
}

/** A template with its values in; a reserved one (`{+path}`) keeps slashes. */
export function expandTemplate(template: string, values: Record<string, string>): string {
    return template.replace(/\{([+#./;?&]?)([^{}]+)\}/g, (_all, op: string, body: string) => {
        const names = body.split(",").map((name) => name.replace(/[*]|:\d+$/g, "").trim());
        const encode = op === "+" || op === "#" ? encodeURI : encodeURIComponent;
        const given = names.filter((name) => values[name]);
        if (given.length === 0) return "";
        if (op === "?" || op === "&") {
            return (
                op + given.map((name) => `${name}=${encodeURIComponent(values[name]!)}`).join("&")
            );
        }
        const joiner = op === "/" ? "/" : op === "." ? "." : op === ";" ? ";" : ",";
        const lead = op === "+" ? "" : op;
        return lead + given.map((name) => encode(values[name]!)).join(joiner);
    });
}

export function toResources(
    plain: readonly unknown[],
    templates: readonly unknown[]
): ConnectorResource[] {
    const fixed = plain.flatMap((entry) => {
        const parsed = resourceSchema.safeParse(entry);
        if (!parsed.success) return [];
        const { uri, name, title, description } = parsed.data;
        return [{ uri, name: title || name || uri, description, variables: [] }];
    });
    const open = templates.flatMap((entry) => {
        const parsed = templateSchema.safeParse(entry);
        if (!parsed.success) return [];
        const { uriTemplate, name, title, description } = parsed.data;
        return [
            {
                uri: uriTemplate,
                name: title || name || uriTemplate,
                description,
                variables: templateVariables(uriTemplate)
            }
        ];
    });
    return [...fixed, ...open].slice(0, CONTEXT_ITEMS);
}

/** Text cut to `most`, saying so when it was. */
export function cutText(value: string, most: number, rest = ""): string {
    if (value.length <= most) return value;
    return `${value.slice(0, most)}\n[cut: ${value.length - most} more characters not included${rest}]`;
}

const contentSchema = z.object({
    type: z.string().optional(),
    text: z.string().optional(),
    uri: z.string().optional(),
    mimeType: z.string().optional(),
    blob: z.string().optional(),
    resource: z
        .object({
            uri: z.string().optional(),
            text: z.string().optional(),
            mimeType: z.string().optional()
        })
        .optional()
});

function contentText(raw: unknown): string {
    const parsed = contentSchema.safeParse(raw);
    if (!parsed.success) return "";
    const part = parsed.data;
    if (part.text !== undefined) return part.text;
    if (part.resource?.text !== undefined) return part.resource.text;
    const kind = part.mimeType ?? part.resource?.mimeType ?? part.type ?? "unknown";
    return `[${kind.slice(0, 60)} content, not readable as text]`;
}

/** The text of a `resources/read` answer. */
export function resourceText(result: unknown, most = CONTEXT_TEXT_MAX): string {
    const contents = (result as { contents?: unknown } | null)?.contents;
    if (!Array.isArray(contents)) return "";
    return cutText(contents.slice(0, 50).map(contentText).filter(Boolean).join("\n\n"), most);
}

/** The text of a `prompts/get` answer, each message under who says it. */
export function promptText(result: unknown, most = CONTEXT_TEXT_MAX): string {
    const messages = (result as { messages?: unknown } | null)?.messages;
    if (!Array.isArray(messages)) return "";
    const lines = messages.slice(0, 50).flatMap((message: unknown) => {
        const entry = message as { role?: unknown; content?: unknown } | null;
        const body = contentText(entry?.content);
        if (!body) return [];
        return [`${entry?.role === "assistant" ? "assistant" : "user"}: ${body}`];
    });
    return cutText(lines.join("\n\n"), most);
}

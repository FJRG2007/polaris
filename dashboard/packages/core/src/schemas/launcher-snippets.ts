/**
 * Comet's snippets: text kept under a name and an optional keyword, inserted
 * from the launcher with its placeholders filled in (`placeholders.ts`) -
 * Raycast's Snippets (manual/snippets). Not Drive's snippets, which are shared
 * code files; these are the account's own text, or an organization's.
 */

import { z } from "zod";
import { fillTemplate, type FillContext, type Filled } from "../placeholders.js";

export const SNIPPET_NAME_MAX = 100;
/** As long as a paste into another program is allowed to be (the desktop's `PASTE_MAX`). */
export const SNIPPET_TEXT_MAX = 20_000;
export const SNIPPET_KEYWORD_MAX = 32;
/** Snippets one account keeps of its own; an organization keeps as many. */
export const MAX_SNIPPETS = 500;
export const SNIPPET_IMPORT_MAX = 1000;

/**
 * A keyword as Raycast allows one: no whitespace, quotes or backticks, which
 * end a word while typing. A prefix such as `;;` or `!` keeps it from being
 * typed by accident.
 */
export const snippetKeywordSchema = z
    .string()
    .trim()
    .min(1)
    .max(SNIPPET_KEYWORD_MAX)
    .regex(/^[^\s"'`‘’“”]+$/u, "No spaces, quotes or backticks");

export const snippetInputSchema = z.object({
    name: z.string().trim().min(1).max(SNIPPET_NAME_MAX),
    text: z.string().min(1).max(SNIPPET_TEXT_MAX).refine((text) => text.trim().length > 0),
    keyword: snippetKeywordSchema.nullable().default(null),
    orgId: z.string().uuid().nullable().default(null)
});

export type SnippetInput = z.input<typeof snippetInputSchema>;
export type SnippetData = z.output<typeof snippetInputSchema>;

export const snippetSaveSchema = snippetInputSchema.extend({ id: z.string().uuid().nullable().default(null) });

export interface LauncherSnippet {
    readonly id: string;
    readonly name: string;
    readonly text: string;
    readonly keyword: string | null;
    readonly orgId: string | null;
    readonly orgName: string | null;
    readonly editable: boolean;
}

export interface SnippetFileEntry {
    readonly name: string;
    readonly text: string;
    readonly keyword?: string;
}

const fileEntrySchema = z.object({ name: z.string(), text: z.string(), keyword: z.string().optional() }).passthrough();

/**
 * Raycast's import file, every entry read on its own: an unreadable one is
 * counted, and a keyword that cannot be one is dropped rather than the snippet.
 */
export function readSnippetFile(raw: unknown): { entries: SnippetData[]; rejected: number } | null {
    const list = z.array(z.unknown()).max(SNIPPET_IMPORT_MAX).safeParse(raw);
    if (!list.success) return null;
    const entries: SnippetData[] = [];
    let rejected = 0;
    for (const item of list.data) {
        const entry = fileEntrySchema.safeParse(item);
        if (!entry.success) {
            rejected += 1;
            continue;
        }
        const keyword = entry.data.keyword && snippetKeywordSchema.safeParse(entry.data.keyword).success ? entry.data.keyword.trim() : null;
        const parsed = snippetInputSchema.safeParse({ name: entry.data.name, text: entry.data.text, keyword });
        if (parsed.success) entries.push(parsed.data);
        else rejected += 1;
    }
    return { entries, rejected };
}

/** The export file: what `readSnippetFile` reads back, and what Raycast imports. */
export function snippetFile(snippets: readonly Pick<LauncherSnippet, "name" | "text" | "keyword">[]): SnippetFileEntry[] {
    return snippets.map((snippet) => ({ name: snippet.name, text: snippet.text, ...(snippet.keyword ? { keyword: snippet.keyword } : {}) }));
}

/** Same name and text: what an import skips as already there. */
export function snippetKey(snippet: Pick<LauncherSnippet, "name" | "text">): string {
    return `${snippet.name.trim().toLowerCase()}\n${snippet.text}`;
}

/**
 * The snippets a term finds, best first: the keyword typed whole, then names
 * that start with it, then names, keywords and text that contain it.
 */
export function matchSnippets(snippets: readonly LauncherSnippet[], term: string, limit = 6): LauncherSnippet[] {
    const typed = term.trim().toLowerCase();
    if (!typed) return [];
    const keyword: LauncherSnippet[] = [];
    const starts: LauncherSnippet[] = [];
    const contains: LauncherSnippet[] = [];
    for (const snippet of snippets) {
        const name = snippet.name.toLowerCase();
        if (snippet.keyword?.toLowerCase() === typed) keyword.push(snippet);
        else if (name.startsWith(typed)) starts.push(snippet);
        else if (typed.length >= 3 && (name.includes(typed) || snippet.keyword?.toLowerCase().includes(typed) || snippet.text.toLowerCase().includes(typed))) {
            contains.push(snippet);
        }
    }
    return [...keyword, ...starts, ...contains].slice(0, limit);
}

/** The text to insert. Arguments a snippet asks for are filled by the caller's values or their defaults. */
export function expandSnippet(text: string, context: FillContext): Filled {
    return fillTemplate(text, context, "text");
}

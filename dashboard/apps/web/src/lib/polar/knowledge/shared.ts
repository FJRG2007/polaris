/**
 * What the knowledge screens, actions and tools agree on. Client-safe.
 */

import { z } from "zod";

export const KNOWLEDGE_MOST = 200;
export const SOURCES_MOST = 500;
export const SOURCES_PAGE = 50;
export const FILE_MAX_BYTES = 20 * 1024 * 1024;
export const TEXT_MAX_CHARS = 200_000;
export const TABLE_ROWS_MOST = 2000;
export const TABLES_MOST = 20;
export const PAGES_MOST = 50;
export const FOLDER_FILES_MOST = 300;

export const SOURCE_KINDS = ["upload", "drive", "text", "note", "web", "database"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const SOURCE_STATES = ["waiting", "reading", "ready", "failed"] as const;
export type SourceState = (typeof SOURCE_STATES)[number];

/** Why a source could not be read, named in `polar.knowledge.errors`. */
export const SOURCE_ERRORS = [
    "unsupported",
    "no_text",
    "too_large",
    "gone",
    "no_access",
    "web_unreachable",
    "db_unreachable",
    "db_statement",
    "search_key",
    "search_limit",
    "failed"
] as const;
export type SourceError = (typeof SOURCE_ERRORS)[number];

export type KnowledgeRole = "owner" | "edit" | "view";

export interface KnowledgeRow {
    id: string;
    name: string;
    description: string;
    role: KnowledgeRole;
    sources: number;
    state: SourceState | "empty";
    /** Who it belongs to, for one shared with the reader. */
    ownerName: string | null;
    sharedWith: number;
}

export interface SourceRow {
    id: string;
    kind: SourceKind;
    label: string;
    status: SourceState;
    error: SourceError | null;
    bytes: number;
    readAt: string | null;
}

export interface KnowledgeDetail {
    id: string;
    name: string;
    description: string;
    role: KnowledgeRole;
    refreshMinutes: number;
    /** The search model its passages were read with; null is words alone. */
    family: string | null;
    families: string[];
}

export interface KnowledgeHit {
    chunkId: string;
    knowledgeId: string;
    knowledge: string;
    title: string;
    heading: string;
    text: string;
    url: string;
    score: "strong" | "good" | "weak";
}

const id = z.string().uuid();
const name = z.string().trim().min(1).max(80);

export const knowledgeIdSchema = id;

export const createKnowledgeSchema = z.object({ name, description: z.string().trim().max(300).default("") });

export const updateKnowledgeSchema = z.object({
    id,
    name: name.optional(),
    description: z.string().trim().max(300).optional(),
    refreshMinutes: z.union([z.literal(60), z.literal(360), z.literal(1440), z.literal(10080)]).optional(),
    family: z.string().max(80).nullable().optional()
});

const table = z.object({ namespace: z.string().max(200).nullable(), name: z.string().min(1).max(200) });

export const addSourceSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("drive"),
        connectionId: id,
        path: z.string().min(1).max(2000),
        dir: z.boolean().default(false)
    }),
    z.object({ kind: z.literal("text"), title: name, text: z.string().trim().min(1).max(TEXT_MAX_CHARS) }),
    z.object({ kind: z.literal("note"), noteId: id }),
    z.object({ kind: z.literal("web"), url: z.string().trim().url().max(2000), sitemap: z.boolean().default(false) }),
    z.object({
        kind: z.literal("database"),
        connectionId: z.string().min(1).max(100),
        tables: z.array(table).max(TABLES_MOST).default([]),
        statement: z.string().trim().max(4000).default("")
    })
]);
export type AddSource = z.infer<typeof addSourceSchema>;

/** Where a passage opens: its collection's page, scrolled to it. */
export function passageUrl(knowledgeId: string, chunkId: string): string {
    return `/polar/settings/knowledge/${knowledgeId}?passage=${chunkId}`;
}

/**
 * The portable form of automations: one versioned JSON file holding one or many,
 * used to export, import and keep templates.
 *
 * A file never carries a secret. A step that used a stored secret keeps a
 * placeholder id, listed beside the graph with the secret's name, and whoever
 * imports it picks their own. Values typed straight into a step under a name
 * that reads as a credential are emptied, and test data pinned on a step is
 * left out.
 */

import { z } from "zod";
import { AUTOMATION_LIMITS, AUTOMATION_MODES, type AutomationGraph } from "./automation-graph.js";

export const AUTOMATION_FILE_FORMAT = "polaris.automations";
export const AUTOMATION_FILE_VERSION = 1;

export const TRANSFER_LIMITS = {
    /** Automations in one file. */
    automations: 100,
    /** A file's size, in characters. */
    characters: 2 * 1024 * 1024,
    secrets: 50
} as const;

const secretEntry = z.object({
    ref: z.string().uuid(),
    name: z.string().max(200),
    kind: z.string().max(40)
});

export const transferAutomationSchema = z.object({
    /** The id it had where it was exported, for references between the file's own. */
    key: z.string().max(64).default(""),
    name: z.string().trim().min(1).max(AUTOMATION_LIMITS.nameLength),
    description: z.string().max(AUTOMATION_LIMITS.descriptionLength).default(""),
    mode: z.enum(AUTOMATION_MODES).default("single"),
    maxRuns: z.number().int().min(1).max(1000).default(10),
    rateLimit: z.number().int().min(1).max(10_000).default(20),
    tags: z.array(z.string().trim().min(1).max(32)).max(10).default([]),
    folder: z.string().trim().max(60).nullable().default(null),
    /** Read one by one, so one unreadable automation does not refuse the rest. */
    graph: z.unknown(),
    secrets: z.array(secretEntry).max(TRANSFER_LIMITS.secrets).default([])
});
export type TransferAutomation = z.infer<typeof transferAutomationSchema>;

export const automationFileSchema = z.object({
    format: z.literal(AUTOMATION_FILE_FORMAT),
    version: z.literal(AUTOMATION_FILE_VERSION),
    exportedAt: z.string().max(40).default(""),
    automations: z.array(transferAutomationSchema).min(1).max(TRANSFER_LIMITS.automations)
});
export type AutomationFile = z.infer<typeof automationFileSchema>;

export const TEMPLATE_VISIBILITIES = ["private", "org", "link"] as const;
export type TemplateVisibility = (typeof TEMPLATE_VISIBILITIES)[number];
/** Where a template shared by link is served, before its token. */
export const TEMPLATE_LINK_PREFIX = "/api/automations/templates/";

export const exportIdsSchema = z.array(z.string().uuid()).min(1).max(TRANSFER_LIMITS.automations);

export const saveTemplateSchema = z.object({
    ids: exportIdsSchema,
    name: z.string().trim().min(1).max(AUTOMATION_LIMITS.nameLength),
    description: z.string().trim().max(AUTOMATION_LIMITS.descriptionLength).default(""),
    visibility: z.enum(TEMPLATE_VISIBILITIES).default("private")
});
export type SaveTemplate = z.infer<typeof saveTemplateSchema>;

export type FileRefusal = "tooLarge" | "notJson" | "notAutomations" | "newerVersion" | "invalid";

export type FileReading =
    | { ok: true; file: AutomationFile }
    | { ok: false; reason: FileRefusal; path?: string };

/** Read the text of a file, saying why when it is not one of these. */
export function readAutomationFile(text: string): FileReading {
    if (text.length > TRANSFER_LIMITS.characters) return { ok: false, reason: "tooLarge" };
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return { ok: false, reason: "notJson" };
    }
    const head = raw as { format?: unknown; version?: unknown } | null;
    if (head?.format !== AUTOMATION_FILE_FORMAT) return { ok: false, reason: "notAutomations" };
    if (typeof head.version === "number" && head.version > AUTOMATION_FILE_VERSION)
        return { ok: false, reason: "newerVersion" };
    const parsed = automationFileSchema.safeParse(raw);
    if (parsed.success) return { ok: true, file: parsed.data };
    return { ok: false, reason: "invalid", path: parsed.error.issues[0]?.path.join(".") };
}

const SECRET_KEYS = new Set(["secretId", "urlSecretId"]);
const SENSITIVE = /authorization|cookie|token|secret|passw|api[-_]?key|signature|^key$|^auth$/i;

/** An address with its sign-in and credential-looking parameters emptied. */
function cleanAddress(value: string): string {
    return value
        .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/i, "$1")
        .replace(/([?&])([^=&#\s]+)=([^&#\s]*)/g, (match, lead, name, held) =>
            SENSITIVE.test(name) && !held.includes("{{") ? `${lead}${name}=` : match
        );
}

export interface StrippedGraph {
    readonly graph: AutomationGraph;
    readonly secrets: z.infer<typeof secretEntry>[];
    /** How many typed-in values were emptied. */
    readonly emptied: number;
}

/**
 * A graph as it may leave this server. `known` names the shelf's secrets by id;
 * `placeholder` makes each stand-in id.
 */
export function stripForExport(
    graph: AutomationGraph,
    known: ReadonlyMap<string, { name: string; kind: string }>,
    placeholder: () => string
): StrippedGraph {
    const refs = new Map<string, z.infer<typeof secretEntry>>();
    let emptied = 0;
    const walk = (value: unknown, key: string): unknown => {
        if (typeof value === "string") {
            if (SECRET_KEYS.has(key)) {
                let entry = refs.get(value);
                if (!entry) {
                    const held = known.get(value);
                    entry = {
                        ref: placeholder(),
                        name: held?.name ?? "",
                        kind: held?.kind ?? ""
                    };
                    refs.set(value, entry);
                }
                return entry.ref;
            }
            const cleaned = cleanAddress(value);
            if (cleaned !== value) emptied += 1;
            return cleaned;
        }
        if (Array.isArray(value)) return value.map((entry) => walk(entry, key));
        if (!value || typeof value !== "object") return value;
        const record = value as Record<string, unknown>;
        // A header, query or form pair: its value is the credential, its name says so.
        const pair =
            typeof record.name === "string" &&
            typeof record.value === "string" &&
            SENSITIVE.test(record.name) &&
            record.value !== "" &&
            !record.value.includes("{{");
        if (pair) emptied += 1;
        return Object.fromEntries(
            Object.entries(record).map(([name, held]) => {
                if (pair && name === "value") return [name, ""];
                if (
                    typeof held === "string" &&
                    held !== "" &&
                    !SECRET_KEYS.has(name) &&
                    SENSITIVE.test(name) &&
                    !held.includes("{{")
                ) {
                    emptied += 1;
                    return [name, ""];
                }
                return [name, walk(held, name)];
            })
        );
    };
    const nodes = graph.nodes.map(({ pinned: _pinned, ...node }) => ({
        ...node,
        config: walk(node.config, "")
    }));
    return {
        graph: { ...graph, nodes } as AutomationGraph,
        secrets: [...refs.values()],
        emptied
    };
}

/**
 * Put the importer's choices where the placeholders were. A placeholder with no
 * choice is taken out, and the step then asks to be filled in.
 */
export function fillSecrets(
    graph: AutomationGraph,
    choices: ReadonlyMap<string, string>
): AutomationGraph {
    const walk = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(walk);
        if (!value || typeof value !== "object") return value;
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>).flatMap(([name, held]) => {
                if (SECRET_KEYS.has(name) && typeof held === "string") {
                    const chosen = choices.get(held);
                    if (chosen) return [[name, chosen]];
                    return name === "urlSecretId" ? [[name, null]] : [];
                }
                return [[name, walk(held)]];
            })
        );
    };
    return {
        ...graph,
        nodes: graph.nodes.map((node) => ({ ...node, config: walk(node.config) }))
    } as AutomationGraph;
}

/** Point references between a file's own automations at their new ids. */
export function remapAutomationRefs(
    graph: AutomationGraph,
    ids: ReadonlyMap<string, string>
): AutomationGraph {
    const swap = (value: unknown): unknown => {
        if (typeof value === "string") return ids.get(value) ?? value;
        if (Array.isArray(value)) return value.map(swap);
        if (!value || typeof value !== "object") return value;
        return Object.fromEntries(Object.entries(value).map(([name, held]) => [name, swap(held)]));
    };
    return {
        ...graph,
        nodes: graph.nodes.map((node) => ({ ...node, config: swap(node.config) }))
    } as AutomationGraph;
}

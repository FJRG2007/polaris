/**
 * What a review board is made of: the kinds of block, and the units two of the
 * diagrams are drawn from. Every block an agent writes is parsed here, so the
 * renderer only ever meets a shape it knows.
 *
 * Adapted from Whiteboard (MIT), see THIRD_PARTY_NOTICES.md.
 */

import { z } from "zod";
import { ANCHOR_FORMS, parseAnchor } from "./anchors";

const text = z.string().max(20_000);
const label = z.string().trim().min(1).max(400);
const id = z.string().regex(/^[\w.-]{1,64}$/);
const handle = z
    .string()
    .regex(/^[A-Za-z][\w-]{0,63}$/, "Use a short name: a letter, then letters, digits, _ or -.");

export const anchorSchema = z
    .string()
    .max(1200)
    .refine((value) => parseAnchor(value) !== null, `Use ${ANCHOR_FORMS} for a source anchor.`);

function block<T extends string, S extends z.ZodRawShape>(type: T, shape: S) {
    return z.object({ id: id.optional(), type: z.literal(type), ...shape }).strict();
}

const codeShape = { language: z.string().max(40).default("text"), text };

const markdown = block("markdown", { markdown: z.string().max(100_000) });
const code = block("code", { ...codeShape, caption: text.optional() });
const divider = block("divider", {});
const codePeek = block("code_peek", { source: anchorSchema, caption: text.optional() });
/** `assetId` is a file a session delivered. */
const image = block("image", { assetId: z.string().uuid(), alt: label, caption: text.optional() });
const traceQuote = block("trace_quote", { traceId: label, eventId: label, text: label });
const definition = block("definition", { term: label, meaning: text, source: anchorSchema.optional() });
const evidence = block("evidence", {
    claim: label,
    verdict: z.enum(["verified", "unverified", "failed"]).default("unverified"),
    links: z
        .array(
            z
                .object({
                    label,
                    source: anchorSchema.optional(),
                    url: z
                        .string()
                        .max(2000)
                        .regex(/^https?:\/\//)
                        .optional()
                })
                .strict()
        )
        .min(1)
        .max(20)
});

export const stepSchema = z
    .object({
        id: id.optional(),
        type: z.literal("step").default("step"),
        from: label,
        to: label,
        label,
        style: z.enum(["call", "return", "async"]).default("call"),
        source: z.union([anchorSchema, z.array(anchorSchema).min(1).max(4)]).optional(),
        explanation: label.optional(),
        code: z.object(codeShape).strict().optional()
    })
    .strict();

const sequence = block("sequence", {
    title: label,
    actors: z.record(z.string().max(64), label),
    steps: z.array(stepSchema).max(100)
});

export const flowNodeSchema = z
    .object({
        id: id.optional(),
        type: z.literal("flow_node").default("flow_node"),
        key: label,
        label: label.optional(),
        description: text.optional(),
        kind: z.enum(["process", "decision", "terminal"]).optional(),
        attachments: z
            .array(z.object({ label, sources: z.array(anchorSchema).min(1).max(8) }).strict())
            .max(8)
            .default([])
    })
    .strict();

export const flowEdgeSchema = z
    .object({
        id: id.optional(),
        type: z.literal("flow_edge").default("flow_edge"),
        from: label,
        to: label,
        label: z.string().max(200).optional(),
        style: z.enum(["solid", "dashed"]).optional()
    })
    .strict();

const flowDiagram = block("flow_diagram", {
    title: label,
    description: text.optional(),
    direction: z.enum(["right", "down"]).optional(),
    nodes: z.array(flowNodeSchema).min(1).max(100),
    edges: z.array(flowEdgeSchema).max(300)
});

export const frameSchema = z
    .object({
        id: id.optional(),
        key: label.optional(),
        parentKey: label.nullable().optional(),
        callSite: anchorSchema.optional(),
        source: anchorSchema,
        contextSources: z.array(anchorSchema).max(100).optional(),
        label: label.optional(),
        via: z
            .object({ kind: z.enum(["call", "queue", "callback", "rpc"]), reason: label })
            .strict()
            .optional()
    })
    .strict();

const callStackDiff = block("call_stack_diff", {
    title: label,
    base: z.array(frameSchema).max(200),
    head: z.array(frameSchema).max(200)
});

export interface DatabaseField {
    label: string;
    dataType: string;
    nullable?: boolean;
    primaryKey?: boolean;
    references?: { store: string; collection: string; field: string };
    example?: unknown;
    fields?: Record<string, DatabaseField>;
}

const fieldSchema: z.ZodType<DatabaseField, z.ZodTypeDef, unknown> = z.lazy(() =>
    z
        .object({
            label,
            dataType: label,
            nullable: z.boolean().optional(),
            primaryKey: z.boolean().optional(),
            references: z.object({ store: label, collection: label, field: label }).strict().optional(),
            example: z.unknown().optional(),
            fields: z.record(fieldSchema).optional()
        })
        .strict()
) as z.ZodType<DatabaseField, z.ZodTypeDef, unknown>;

const operationSchema = z
    .object({
        id: id.optional(),
        kind: z.enum(["read", "write"]),
        store: label,
        collection: label,
        field: label.optional(),
        actor: label,
        label: label.optional(),
        detail: label.optional(),
        source: anchorSchema
    })
    .strict();

const databaseLens = block("database_lens", {
    title: label,
    actors: z.record(z.object({ label }).strict()),
    stores: z.record(
        z
            .object({
                label,
                storage: z.enum(["relational", "document"]),
                dataStoreKind: z
                    .enum(["database", "objectStore", "bucket", "artifactStore", "fileStore"])
                    .optional(),
                collections: z.record(
                    z
                        .object({ label, fields: z.record(fieldSchema), source: anchorSchema.optional() })
                        .strict()
                )
            })
            .strict()
    ),
    useCases: z
        .array(
            z
                .object({
                    id: id.optional(),
                    label,
                    summary: text.optional(),
                    operations: z.array(operationSchema).min(1).max(100)
                })
                .strict()
        )
        .min(1)
        .max(30)
});

/** The modules of the change and how they depend on each other. Carried in the
 *  block rather than in a separate map object, so a board is complete on its
 *  own; each module's added and removed lines are counted from the board's own
 *  diff (`module-counts.ts`). */
const softwareMap = block("software_map", {
    title: label,
    focus: handle.optional(),
    modules: z
        .array(
            z
                .object({
                    key: handle,
                    label,
                    parent: handle.optional(),
                    /** Repository files, or folders ending in "/", the module is. */
                    paths: z.array(z.string().max(1024)).max(50).default([])
                })
                .strict()
        )
        .min(1)
        .max(80),
    links: z
        .array(z.object({ from: handle, to: handle, label: z.string().max(80).optional() }).strict())
        .max(200)
        .default([])
});

/** A free diagram (entity relationships, states, classes and the rest), written
 *  in Mermaid, which is drawn with its strict security level. */
const diagram = block("diagram", { title: label, mermaid: z.string().min(1).max(20_000), caption: text.optional() });

const codeRange = z.union([
    anchorSchema,
    z.object({ source: anchorSchema, label: z.string().min(1).max(48) }).strict()
]);
const codeNames = z.array(handle).min(1).max(8).optional();
const height = z.union([z.literal("auto"), z.number().int().min(120).max(1200)]).default("auto");
const html = z.string().min(1).max(200_000);
const scenarioKey = { key: handle, label: z.string().min(1).max(32) };

const animation = block("animation", {
    title: label,
    html,
    frames: z
        .array(
            z
                .object({
                    key: handle,
                    title: label,
                    label: z.string().min(1).max(24).optional(),
                    caption: text.optional(),
                    duration: z.number().int().min(300).max(30_000).optional(),
                    data: z
                        .unknown()
                        .refine((value) => value === undefined || JSON.stringify(value).length <= 20_000),
                    code: codeNames
                })
                .strict()
        )
        .min(1)
        .max(60),
    scenarios: z
        .array(z.object({ ...scenarioKey, frames: z.array(handle).min(1).max(60) }).strict())
        .min(2)
        .max(8)
        .optional(),
    code: z.record(codeRange).default({}),
    height
});

const clip = block("clip", {
    title: label,
    html,
    markers: z
        .array(z.object({ key: handle, title: label, caption: text.optional(), code: codeNames }).strict())
        .min(1)
        .max(60),
    scenarios: z.array(z.object(scenarioKey).strict()).min(2).max(8).optional(),
    code: z.record(codeRange).default({}),
    height
});

const leaves = [
    markdown,
    code,
    divider,
    codePeek,
    sequence,
    callStackDiff,
    databaseLens,
    image,
    traceQuote,
    softwareMap,
    flowDiagram,
    animation,
    clip,
    diagram,
    definition,
    evidence
] as const;

type Leaf = z.infer<(typeof leaves)[number]>;

export interface SectionBlock {
    id?: string;
    type: "section";
    title: string;
    defaultCollapsed?: boolean;
    children: Block[];
}

export interface CalloutBlock {
    id?: string;
    type: "callout";
    title?: string;
    tone: "info" | "warning" | "danger" | "success";
    children: Block[];
}

export type Block = Leaf | SectionBlock | CalloutBlock;

export const blockSchema: z.ZodType<Block, z.ZodTypeDef, unknown> = z.lazy(() =>
    z.discriminatedUnion("type", [
        ...leaves,
        block("section", {
            title: label,
            defaultCollapsed: z.boolean().optional(),
            children: z.array(blockSchema).max(200)
        }),
        block("callout", {
            title: label.optional(),
            tone: z.enum(["info", "warning", "danger", "success"]).default("info"),
            children: z.array(blockSchema).max(50)
        })
    ])
) as z.ZodType<Block, z.ZodTypeDef, unknown>;

export type BlockType = Block["type"];

export type BlockOf<T extends BlockType> = Extract<Block, { type: T }>;

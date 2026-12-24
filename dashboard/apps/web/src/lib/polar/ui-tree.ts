/**
 * `render_ui`: a small tree of Polaris's own components the model can lay an
 * answer out with - cards, rows, text, badges, lists, tables, charts, key and
 * value pairs, progress, buttons and simple forms. The model writes data, never
 * markup: every node is one of the kinds below, read through its own schema,
 * and whatever is not (an unknown kind, a malformed node, anything past the
 * size limits) is dropped rather than failing the whole tree. Text is drawn as
 * text, never as HTML.
 *
 * A button or a form never opens an address and never runs a script. Its
 * action either sends a message back into the chat as the person, or asks for
 * one of Polar's tools by name with typed arguments - also sent as a message,
 * so the call goes through the turn and every permission it carries.
 *
 * The field names are short on purpose: the tool's definition is sent with the
 * turns that offer it, and every byte of it is paid for. They are documented
 * once, in `UI_TREE_GUIDE`.
 *
 * Versioned (`v`): a stored tree of a version this build does not know draws as
 * nothing rather than as a guess.
 *
 * Pure; shared by the server (the tool) and the browser (drawing a stored part).
 */

import { z } from "zod";

export const RENDER_UI_TOOL = "render_ui";
export const UI_TREE_VERSION = 1;

/** Deepest nesting drawn; a node below it is dropped. */
export const UI_DEPTH_MAX = 6;
/** Most nodes one tree draws, children included. */
export const UI_NODES_MAX = 300;

const short = z.string().trim().min(1).max(120);
const prose = z.string().trim().min(1).max(1_000);
const id = z
    .string()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/);
const number = z.number().finite();
const cell = z.union([z.string().max(300), number, z.null()]);

/** What a button or a form does. A message is sent as the person; a tool is
 *  asked for by name, its arguments plain values only. */
const action = z.union([
    z.object({ send: prose }).strict(),
    z
        .object({
            tool: id,
            args: z.record(id, z.union([z.string().max(500), number, z.boolean(), z.null()])).optional()
        })
        .strict()
]);
export type UiAction = z.infer<typeof action>;

const tone = z.enum(["ok", "warn", "bad", "info"]).optional();

const leaves = {
    text: z.object({ t: z.literal("text"), v: prose }),
    title: z.object({ t: z.literal("title"), v: short }),
    caption: z.object({ t: z.literal("caption"), v: prose }),
    badge: z.object({ t: z.literal("badge"), v: short, tone }),
    image: z.object({
        t: z.literal("image"),
        /** Only an https address: no data, no script, no page of this site. */
        src: z
            .string()
            .max(2_000)
            .url()
            .refine((value) => value.startsWith("https://"), "https only"),
        alt: short
    }),
    li: z.object({ t: z.literal("li"), v: short, d: prose.optional(), b: short.optional(), tone }),
    table: z.object({
        t: z.literal("table"),
        cols: z.array(short).min(1).max(12),
        rows: z.array(z.array(cell).max(12)).min(1).max(200)
    }),
    chart: z.object({
        t: z.literal("chart"),
        k: z.enum(["bar", "line", "pie"]),
        x: z.array(z.string().trim().min(1).max(60)).min(1).max(60),
        s: z
            .array(z.object({ n: short, v: z.array(number.nullable()).min(1).max(60) }))
            .min(1)
            .max(4),
        u: z.string().max(16).optional()
    }),
    kv: z.object({
        t: z.literal("kv"),
        items: z.array(z.tuple([short, z.union([z.string().max(300), number])])).min(1).max(30)
    }),
    progress: z.object({ t: z.literal("progress"), v: number.min(0).max(100), l: short.optional() }),
    button: z.object({ t: z.literal("button"), l: short, a: action }),
    select: z.object({
        t: z.literal("select"),
        id,
        l: short,
        o: z.array(short).min(1).max(50),
        v: short.optional()
    }),
    input: z.object({ t: z.literal("input"), id, l: short, v: z.string().max(500).optional(), ph: short.optional() }),
    divider: z.object({ t: z.literal("divider") }),
    code: z.object({ t: z.literal("code"), v: z.string().min(1).max(4_000), lang: z.string().max(20).optional() })
} as const;

type Leaf = { [K in keyof typeof leaves]: z.infer<(typeof leaves)[K]> }[keyof typeof leaves];
export type UiField = z.infer<typeof leaves.select> | z.infer<typeof leaves.input>;

/** A node with children: drawn around what it holds. */
export type UiNode =
    | Leaf
    | { t: "card"; title?: string; c: UiNode[] }
    | { t: "row"; c: UiNode[] }
    | { t: "col"; c: UiNode[] }
    | { t: "list"; c: Extract<Leaf, { t: "li" }>[] }
    | { t: "form"; c: UiField[]; submit: string; a: UiAction };

export interface UiTree {
    v: number;
    n: UiNode[];
}

const CONTAINERS = new Set(["card", "row", "col", "list", "form"]);
export const UI_KINDS: readonly string[] = [...Object.keys(leaves), ...CONTAINERS];

const formHead = z.object({ t: z.literal("form"), submit: short, a: action });
const cardHead = z.object({ title: short.optional() });

/**
 * One node read, or null to drop it. `budget` counts the nodes left to draw
 * and is spent as they are read, so a tree that is too large keeps its start.
 */
function readNode(raw: unknown, depth: number, budget: { left: number }): UiNode | null {
    if (budget.left <= 0 || depth > UI_DEPTH_MAX) return null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const kind = (raw as { t?: unknown }).t;
    if (typeof kind !== "string") return null;
    if (CONTAINERS.has(kind)) {
        budget.left -= 1;
        const children = (raw as { c?: unknown }).c;
        const read = (Array.isArray(children) ? children : [])
            .map((child) => readNode(child, depth + 1, budget))
            .filter((child): child is UiNode => child !== null);
        if (kind === "list") {
            const items = read.filter((child): child is Extract<Leaf, { t: "li" }> => child.t === "li");
            return items.length > 0 ? { t: "list", c: items } : null;
        }
        if (kind === "form") {
            const head = formHead.safeParse(raw);
            const fields = read.filter((child): child is UiField => child.t === "select" || child.t === "input");
            return head.success && fields.length > 0 ? { ...head.data, c: fields } : null;
        }
        if (read.length === 0) return null;
        if (kind === "card") {
            const head = cardHead.safeParse(raw);
            return { t: "card", ...(head.success && head.data.title ? { title: head.data.title } : {}), c: read };
        }
        return { t: kind as "row" | "col", c: read };
    }
    const schema = (leaves as Record<string, z.ZodTypeAny>)[kind];
    if (!schema) return null;
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return null;
    budget.left -= 1;
    return parsed.data as Leaf;
}

/**
 * A tree as it is drawn: the nodes that pass, in order, or null when none do
 * or the version is not this build's. Also reads a tree still being written
 * (a partial input while it streams): whatever is complete so far is drawn.
 */
export function readUiTree(raw: unknown): UiTree | null {
    if (!raw || typeof raw !== "object") return null;
    const { v, n } = raw as { v?: unknown; n?: unknown };
    if (v !== undefined && v !== UI_TREE_VERSION) return null;
    if (!Array.isArray(n)) return null;
    const budget = { left: UI_NODES_MAX };
    const nodes = n
        .map((node) => readNode(node, 1, budget))
        .filter((node): node is UiNode => node !== null);
    return nodes.length > 0 ? { v: UI_TREE_VERSION, n: nodes } : null;
}

/**
 * The tool's input as the model is told it: kept loose on purpose (`n` is an
 * array of objects), because the whole node grammar as JSON Schema would cost
 * several times the tokens of the one paragraph below. The real check is
 * `readUiTree`, run by the tool, which tells the model what it dropped.
 */
export const renderUiInputSchema = z.object({
    v: z.literal(UI_TREE_VERSION).optional(),
    n: z.array(z.record(z.string(), z.unknown())).min(1).max(60)
});

/** Every field name, once. Sent as the tool's description. */
export const UI_TREE_GUIDE = [
    "Lay out an answer with Polaris components instead of Markdown when it is structured: comparisons, lists, dashboards, records.",
    "n: array of nodes; each node {t:kind,...}. Containers (c: children): card{title?}, row, col, list (c: li only), form{submit,a} (c: select|input).",
    "Leaves: text{v}, title{v}, caption{v}, badge{v,tone?}, li{v,d?:detail,b?:badge,tone?}, table{cols:[..],rows:[[..]]},",
    "chart{k:bar|line|pie,x:[labels],s:[{n:name,v:[numbers]}],u?:unit}, kv{items:[[label,value]]}, progress{v:0-100,l?},",
    "button{l:label,a}, select{id,l,o:[options],v?}, input{id,l,v?,ph?}, divider, code{v,lang?}, image{src:https,alt}.",
    "tone: ok|warn|bad|info. a (action): {send:text} sends a message as the person, or {tool:name,args?} asks for that tool.",
    "Do not repeat the same content as text afterwards."
].join(" ");

const FENCE = "```";

/** The tree as Markdown: what is copied, exported and read back to the model. */
export function uiTreeMarkdown(tree: UiTree): string {
    const lines: string[] = [];
    const walk = (node: UiNode): void => {
        switch (node.t) {
            case "card":
                if (node.title) lines.push(`**${node.title}**`);
                node.c.forEach(walk);
                return;
            case "row":
            case "col":
                node.c.forEach(walk);
                return;
            case "list":
                for (const item of node.c) {
                    lines.push(`- ${item.v}${item.b ? ` [${item.b}]` : ""}${item.d ? `: ${item.d}` : ""}`);
                }
                return;
            case "form":
                lines.push(node.c.map((field) => field.l).join(", "));
                return;
            case "title":
                lines.push(`### ${node.v}`);
                return;
            case "text":
            case "caption":
                lines.push(node.v);
                return;
            case "badge":
                lines.push(`[${node.v}]`);
                return;
            case "li":
                lines.push(`- ${node.v}`);
                return;
            case "table":
                lines.push(
                    `| ${node.cols.join(" | ")} |`,
                    `| ${node.cols.map(() => "---").join(" | ")} |`,
                    ...node.rows.map((row) => `| ${row.map((value) => (value === null ? "" : String(value))).join(" | ")} |`)
                );
                return;
            case "chart":
                for (const series of node.s) {
                    lines.push(
                        `${series.n}: ${node.x.map((label, index) => `${label} ${series.v[index] ?? "-"}${node.u ?? ""}`).join(", ")}`
                    );
                }
                return;
            case "kv":
                for (const [label, value] of node.items) lines.push(`- ${label}: ${value}`);
                return;
            case "progress":
                lines.push(`${node.l ? `${node.l}: ` : ""}${node.v}%`);
                return;
            case "button":
                lines.push(`[${node.l}]`);
                return;
            case "code":
                lines.push(`${FENCE}${node.lang ?? ""}`, node.v, FENCE);
                return;
            case "image":
                lines.push(node.alt);
                return;
            default:
                return;
        }
    };
    tree.n.forEach(walk);
    return lines.join("\n");
}

/** The message a button's or a form's action sends. A tool asked for is
 *  written as a request the turn then runs under its own permissions. */
export function actionMessage(
    action: UiAction,
    values: Readonly<Record<string, string>> = {},
    fields: readonly UiField[] = []
): string {
    const filled = fields
        .map((field) => `${field.l}: ${values[field.id] ?? field.v ?? ""}`)
        .join("\n");
    if ("send" in action) return filled ? `${action.send}\n\n${filled}` : action.send;
    const args = { ...(action.args ?? {}), ...values };
    return `Run ${action.tool} with ${JSON.stringify(args)}`;
}

/** Whether this turn's question reads like one a layout helps: a comparison,
 *  a list, a table, a summary or a dashboard. English and Spanish. */
const LAYOUT_WORDS =
    /\b(compare|comparison|versus|vs\.?|table|list|dashboard|overview|summary|summari[sz]e|breakdown|ranking|rank|pros and cons|compara|comparaci[oó]n|comparativa|tabla|lista|listado|resumen|resume|panel|clasificaci[oó]n|ventajas y desventajas)\b/i;

export function wantsLayout(question: string): boolean {
    return LAYOUT_WORDS.test(question);
}

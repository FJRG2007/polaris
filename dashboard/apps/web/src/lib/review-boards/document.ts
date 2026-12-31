/**
 * A board's document: its blocks, the edits an agent makes to them one at a
 * time, the checks a field schema cannot express, and what is read out of it
 * (headings, search text, the code it points at).
 *
 * Pure, so every rule here is asserted in a test.
 */

import { z } from "zod";
import { parseAnchor, type SourceSelection } from "./anchors";
import { blockSchema, flowEdgeSchema, flowNodeSchema, stepSchema, type Block } from "./blocks";

export const MAX_BLOCKS = 500;
/** The stored document, serialized. */
export const MAX_DOCUMENT_BYTES = 2_000_000;

/** A refusal written for the agent that made the edit. */
export class BoardInputError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "BoardInputError";
    }
}

const blockId = z.string().min(1).max(64);

/** One change to the document. `after` names the block it follows; left out,
 *  it goes at the end of `into` (a section or callout) or of the board. */
export const editSchema = z.discriminatedUnion("op", [
    z
        .object({ op: z.literal("insert"), block: z.unknown(), into: blockId.optional(), after: blockId.optional() })
        .strict(),
    z.object({ op: z.literal("replace"), id: blockId, block: z.unknown() }).strict(),
    z.object({ op: z.literal("remove"), id: blockId }).strict(),
    z.object({ op: z.literal("move"), id: blockId, into: blockId.optional(), after: blockId.optional() }).strict(),
    /** One step, node or edge added to a diagram, so it can be drawn as it is worked out. */
    z
        .object({
            op: z.literal("draw"),
            id: blockId,
            step: z.unknown().optional(),
            node: z.unknown().optional(),
            edge: z.unknown().optional()
        })
        .strict()
]);

export type BoardEdit = z.infer<typeof editSchema>;

/** The units of a diagram block, which carry ids of their own. */
function unitsOf(block: Block): { id?: string }[] {
    if (block.type === "sequence") return block.steps;
    if (block.type === "flow_diagram") return [...block.nodes, ...block.edges];
    if (block.type === "call_stack_diff") return [...block.base, ...block.head];
    if (block.type === "database_lens")
        return block.useCases.flatMap((useCase) => [useCase, ...useCase.operations]);
    return [];
}

export function childrenOf(block: Block): Block[] | null {
    return block.type === "section" || block.type === "callout" ? block.children : null;
}

export function* walk(blocks: readonly Block[]): Generator<Block> {
    for (const block of blocks) {
        yield block;
        const children = childrenOf(block);
        if (children) yield* walk(children);
    }
}

/** Where a block sits: the list it is in and its place there. */
function locate(blocks: Block[], id: string): { list: Block[]; index: number } | null {
    for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index]!;
        if (block.id === id) return { list: blocks, index };
        const children = childrenOf(block);
        const found = children ? locate(children, id) : null;
        if (found) return found;
    }
    return null;
}

function requireBlock(blocks: Block[], id: string) {
    const found = locate(blocks, id);
    if (!found) throw new BoardInputError(`No block has the id ${id}.`);
    return found;
}

function issues(error: z.ZodError): string {
    return error.issues
        .slice(0, 8)
        .map((issue) => `${issue.path.join(".") || "block"}: ${issue.message}`)
        .join("; ");
}

export function parseBlock(value: unknown): Block {
    const parsed = blockSchema.safeParse(value);
    if (!parsed.success) throw new BoardInputError(issues(parsed.error));
    return parsed.data;
}

/** Ids for everything that has none, counted up from what the board has used. */
export function assignIds(blocks: Block[], next: number): number {
    let counter = next;
    for (const block of walk(blocks)) {
        block.id ??= `b${counter++}`;
        for (const unit of unitsOf(block)) unit.id ??= `u${counter++}`;
    }
    return counter;
}

function unique(keys: readonly string[], what: string): void {
    if (new Set(keys).size !== keys.length) throw new BoardInputError(`${what} must be unique.`);
}

function checkBlock(block: Block): void {
    switch (block.type) {
        case "sequence":
            for (const step of block.steps) {
                for (const actor of [step.from, step.to])
                    if (!Object.hasOwn(block.actors, actor))
                        throw new BoardInputError(`Unknown actor ${actor} in "${block.title}".`);
                const given = [step.source, step.explanation, step.code].filter((value) => value !== undefined);
                if (given.length !== 1)
                    throw new BoardInputError("A step needs exactly one of source, explanation or code.");
            }
            return;
        case "flow_diagram": {
            const keys = block.nodes.map((node) => node.key);
            unique(keys, "Flow node keys");
            for (const edge of block.edges)
                if (!keys.includes(edge.from) || !keys.includes(edge.to))
                    throw new BoardInputError(`Unknown flow endpoint: ${edge.from} -> ${edge.to}.`);
            return;
        }
        case "call_stack_diff":
            for (const side of [block.base, block.head]) {
                unique(
                    side.flatMap((frame) => (frame.key ? [frame.key] : [])),
                    "Frame keys on one side"
                );
                side.forEach((frame, index) => {
                    if (frame.parentKey && !side.slice(0, index).some((other) => other.key === frame.parentKey))
                        throw new BoardInputError("A frame parentKey must name an earlier frame on the same side.");
                });
            }
            return;
        case "database_lens":
            for (const useCase of block.useCases)
                for (const operation of useCase.operations) {
                    const collection = block.stores[operation.store]?.collections[operation.collection];
                    if (!Object.hasOwn(block.actors, operation.actor) || !collection)
                        throw new BoardInputError(
                            `"${useCase.label}" names an actor, store or collection the lens does not declare.`
                        );
                    let fields: typeof collection.fields | undefined = collection.fields;
                    for (const part of operation.field?.split(".") ?? []) {
                        const field: (typeof collection.fields)[string] | undefined = fields?.[part];
                        if (!field) throw new BoardInputError(`Unknown field ${operation.field}.`);
                        fields = field.fields;
                    }
                }
            return;
        case "software_map": {
            const keys = block.modules.map((module) => module.key);
            unique(keys, "Module keys");
            const known = (key: string) => keys.includes(key);
            if (
                block.modules.some((module) => module.parent && !known(module.parent)) ||
                block.links.some((link) => !known(link.from) || !known(link.to)) ||
                (block.focus && !known(block.focus))
            )
                throw new BoardInputError("The map names a module it does not declare.");
            return;
        }
        case "animation":
        case "clip": {
            const steps = block.type === "animation" ? block.frames : block.markers;
            const keys = steps.map((step) => step.key);
            unique(keys, "Frame and marker keys");
            unique(block.scenarios?.map((scenario) => scenario.key) ?? [], "Scenario keys");
            for (const step of steps)
                for (const name of step.code ?? [])
                    if (!Object.hasOwn(block.code, name))
                        throw new BoardInputError(`"${step.key}" lists code "${name}", which is not declared.`);
            if (block.type === "animation") {
                const labelled = block.frames.filter((frame) => frame.label).length;
                if (labelled && labelled !== block.frames.length)
                    throw new BoardInputError("Give every frame a label, or none.");
                for (const scenario of block.scenarios ?? []) {
                    unique(scenario.frames, `The frames of scenario "${scenario.key}"`);
                    if (scenario.frames.some((key) => !keys.includes(key)))
                        throw new BoardInputError(`Scenario "${scenario.key}" names an unknown frame.`);
                }
            }
            return;
        }
        default:
            return;
    }
}

export function checkDocument(blocks: Block[]): void {
    const ids: string[] = [];
    let count = 0;
    for (const block of walk(blocks)) {
        count += 1;
        if (block.id) ids.push(block.id);
        checkBlock(block);
    }
    if (count > MAX_BLOCKS) throw new BoardInputError(`A board holds at most ${MAX_BLOCKS} blocks.`);
    unique(ids, "Block ids");
    if (JSON.stringify(blocks).length > MAX_DOCUMENT_BYTES)
        throw new BoardInputError("The board is too large; split it into child boards.");
}

function listFor(blocks: Block[], into: string | undefined): Block[] {
    if (!into) return blocks;
    const { list, index } = requireBlock(blocks, into);
    const children = childrenOf(list[index]!);
    if (!children) throw new BoardInputError(`Block ${into} holds no children.`);
    return children;
}

function place(blocks: Block[], block: Block, into: string | undefined, after: string | undefined): void {
    if (after) {
        const { list, index } = requireBlock(blocks, after);
        list.splice(index + 1, 0, block);
        return;
    }
    listFor(blocks, into).push(block);
}

function draw(block: Block, edit: Extract<BoardEdit, { op: "draw" }>): void {
    const parse = <T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown): T => {
        const parsed = schema.safeParse(value);
        if (!parsed.success) throw new BoardInputError(issues(parsed.error));
        return parsed.data;
    };
    if (block.type === "sequence" && edit.step !== undefined) block.steps.push(parse(stepSchema, edit.step));
    else if (block.type === "flow_diagram" && (edit.node !== undefined || edit.edge !== undefined)) {
        if (edit.node !== undefined) block.nodes.push(parse(flowNodeSchema, edit.node));
        if (edit.edge !== undefined) block.edges.push(parse(flowEdgeSchema, edit.edge));
    } else throw new BoardInputError("draw adds a step to a sequence, or a node or edge to a flow_diagram.");
}

/**
 * The document after `edits`, all of them or none: the input is never touched,
 * and the result is checked as a whole.
 */
export function applyEdits(
    document: readonly Block[],
    edits: readonly BoardEdit[],
    next: number
): { blocks: Block[]; next: number; changed: string[] } {
    let blocks = structuredClone(document) as Block[];
    let counter = next;
    const changed: string[] = [];
    for (const edit of edits) {
        if (edit.op === "insert") {
            const block = parseBlock(edit.block);
            place(blocks, block, edit.into, edit.after);
            counter = assignIds(blocks, counter);
            changed.push(block.id!);
        } else if (edit.op === "replace") {
            const block = parseBlock(edit.block);
            block.id = edit.id;
            const { list, index } = requireBlock(blocks, edit.id);
            list[index] = block;
            counter = assignIds(blocks, counter);
            changed.push(edit.id);
        } else if (edit.op === "remove") {
            const { list, index } = requireBlock(blocks, edit.id);
            list.splice(index, 1);
            changed.push(edit.id);
        } else if (edit.op === "move") {
            const { list, index } = requireBlock(blocks, edit.id);
            const [block] = list.splice(index, 1);
            // A target inside the moved block is gone from the tree now, so
            // `place` refuses it rather than losing both.
            place(blocks, block!, edit.into, edit.after);
            changed.push(edit.id);
        } else {
            const { list, index } = requireBlock(blocks, edit.id);
            draw(list[index]!, edit);
            counter = assignIds(blocks, counter);
            changed.push(edit.id);
        }
    }
    checkDocument(blocks);
    return { blocks, next: counter, changed };
}

/** A heading's address within a board. */
export function slug(title: string): string {
    return (
        title
            .toLowerCase()
            .normalize("NFKD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^\p{L}\p{N}]+/gu, "-")
            .replace(/^-+|-+$/g, "") || "section"
    );
}

export interface OutlineItem {
    readonly blockId: string;
    readonly anchor: string;
    readonly title: string;
    readonly depth: number;
}

/** Every section title and Markdown heading, in reading order, with anchors
 *  made unique the way a repeated heading is: `name`, `name-2`, ... */
export function outlineOf(blocks: readonly Block[]): OutlineItem[] {
    const used = new Map<string, number>();
    const items: OutlineItem[] = [];
    const add = (blockId: string, title: string, depth: number) => {
        const base = slug(title);
        const seen = (used.get(base) ?? 0) + 1;
        used.set(base, seen);
        items.push({ blockId, anchor: seen === 1 ? base : `${base}-${seen}`, title, depth });
    };
    const visit = (list: readonly Block[], depth: number) => {
        for (const block of list) {
            if (block.type === "section") add(block.id!, block.title, depth);
            if (block.type === "markdown") {
                let fenced = false;
                for (const line of block.markdown.split("\n")) {
                    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
                    const heading = fenced ? null : /^(#{1,4})\s+(.+?)\s*#*$/.exec(line);
                    if (heading) add(block.id!, heading[2]!, depth + heading[1]!.length - 1);
                }
            }
            const children = childrenOf(block);
            if (children) visit(children, depth + 1);
        }
    };
    visit(blocks, 0);
    return items;
}

/** Every anchor a block points at, its units' included, not its children's. */
export function sourcesOf(block: Block): string[] {
    const list: (string | undefined)[] = [];
    switch (block.type) {
        case "code_peek":
            list.push(block.source);
            break;
        case "definition":
            list.push(block.source);
            break;
        case "evidence":
            list.push(...block.links.map((link) => link.source));
            break;
        case "sequence":
            list.push(...block.steps.flatMap((step) => (step.source ? [step.source].flat() : [])));
            break;
        case "flow_diagram":
            list.push(...block.nodes.flatMap((node) => node.attachments.flatMap((item) => item.sources)));
            break;
        case "call_stack_diff":
            for (const frame of [...block.base, ...block.head])
                list.push(frame.source, frame.callSite, ...(frame.contextSources ?? []));
            break;
        case "database_lens":
            list.push(
                ...Object.values(block.stores).flatMap((store) =>
                    Object.values(store.collections).map((collection) => collection.source)
                ),
                ...block.useCases.flatMap((useCase) => useCase.operations.map((operation) => operation.source))
            );
            break;
        case "animation":
        case "clip":
            list.push(...Object.values(block.code).map((range) => (typeof range === "string" ? range : range.source)));
            break;
        case "markdown":
            list.push(
                ...[...block.markdown.matchAll(/\]\(whiteboard:source\/([^)\s]+)\)/g)].map((match) => match[1])
            );
            break;
        default:
            break;
    }
    return list.filter((source): source is string => source !== undefined);
}

export function selectionsOf(blocks: readonly Block[]): SourceSelection[] {
    return [...walk(blocks)].flatMap((block) =>
        sourcesOf(block).flatMap((source) => {
            const parsed = parseAnchor(source);
            return parsed ? [parsed] : [];
        })
    );
}

/** A block's words, for search: its titles, prose, labels and file names. */
export function searchText(block: Block): string {
    const words: string[] = [];
    const visit = (value: unknown, key: string) => {
        if (typeof value === "string") {
            if (key !== "type" && key !== "id" && key !== "html") words.push(value);
        } else if (Array.isArray(value)) value.forEach((item) => visit(item, key));
        else if (value && typeof value === "object")
            for (const [name, item] of Object.entries(value)) if (name !== "children") visit(item, name);
    };
    visit(block, "");
    return words.join(" ");
}

/**
 * Blocks matching `query`, best first. Every word must be found, as a run of
 * characters in order (so "rvbrd" finds "review board"); a plain substring
 * ranks above a scattered one.
 */
export function searchBlocks(blocks: readonly Block[], query: string): string[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const scored: { id: string; score: number }[] = [];
    for (const block of walk(blocks)) {
        const haystack = searchText(block).toLowerCase();
        let score = 0;
        const all = terms.every((term) => {
            if (haystack.includes(term)) {
                score += 10;
                return true;
            }
            // Scattered letters count only inside one word, or anything matches.
            return haystack.split(/\W+/).some((word) => {
                let at = 0;
                for (const letter of word) if (letter === term[at]) at += 1;
                if (at === term.length) score += 1;
                return at === term.length;
            });
        });
        if (all) scored.push({ id: block.id!, score });
    }
    return scored.sort((a, b) => b.score - a.score).map((item) => item.id);
}

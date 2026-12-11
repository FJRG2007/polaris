/**
 * An edit split into hunks the person keeps or rejects one by one, before it
 * reaches the file: the prompt shows each run of changed lines with a little
 * context, and the answer names the hunks kept. Both sides split the same two
 * texts with `splitHunks`, so a hunk's number means the same change on the
 * page and in the agent that applies it.
 *
 * Lines are split on "\n" only and keep a "\r" they end with, so applying
 * every hunk gives exactly the new text and applying none exactly the old,
 * line endings and the last newline included. Pure and client-safe.
 */

import { z } from "zod";
import { lineOps } from "@/lib/polar/action-diff";

/** The most of both texts together a prompt offers as hunks; a larger edit
 *  is answered whole. Well under what the permission route reads (256 KiB),
 *  since a Write's prompt carries the file as it was beside its new content. */
export const HUNK_TEXT_MOST = 96 * 1024;
/** The most hunks one prompt offers one by one. */
export const HUNKS_MOST = 200;
/** Context lines shown around a hunk. */
const CONTEXT = 3;

export interface Hunk {
    readonly index: number;
    /** Where the hunk starts in the old text, counted from 1. */
    readonly oldStart: number;
    readonly removed: readonly string[];
    readonly added: readonly string[];
    readonly before: readonly string[];
    readonly after: readonly string[];
}

/** The two sides of an edit offered as hunks: the file (or the replaced
 *  excerpt) before and after. `before` is null for a new file. */
export const hunkDiffSchema = z.object({
    path: z.string().max(4_096),
    before: z.string().max(HUNK_TEXT_MOST).nullable(),
    after: z.string().max(HUNK_TEXT_MOST)
});
export type HunkDiff = z.infer<typeof hunkDiffSchema>;

/** The hunks kept, by number, as an answer carries them. */
export const keptHunksSchema = z.array(z.number().int().min(0).max(HUNKS_MOST - 1)).max(HUNKS_MOST);

function rawLines(text: string): string[] {
    return text === "" ? [] : text.split("\n");
}

type Block = { readonly start: number; readonly end: number };

/** The op ranges [start, end) that are runs of changes, in order. */
function changeBlocks(kinds: readonly string[]): Block[] {
    const blocks: Block[] = [];
    let index = 0;
    while (index < kinds.length) {
        if (kinds[index] === "ctx") {
            index++;
            continue;
        }
        const start = index;
        while (index < kinds.length && kinds[index] !== "ctx") index++;
        blocks.push({ start, end: index });
    }
    return blocks;
}

/** The hunks from `before` to `after`: every run of changed lines, in order. */
export function splitHunks(before: string, after: string): Hunk[] {
    const ops = lineOps(rawLines(before), rawLines(after));
    const blocks = changeBlocks(ops.map((op) => op.kind));
    const strip = (text: string) => text.replace(/\r$/, "");
    return blocks.map((block, index) => {
        const oldStart = ops.slice(0, block.start).filter((op) => op.kind !== "add").length + 1;
        const lead: string[] = [];
        for (let k = block.start - 1; k >= 0 && lead.length < CONTEXT && ops[k]!.kind === "ctx"; k--) lead.unshift(strip(ops[k]!.text));
        const trail: string[] = [];
        for (let k = block.end; k < ops.length && trail.length < CONTEXT && ops[k]!.kind === "ctx"; k++) trail.push(strip(ops[k]!.text));
        const part = ops.slice(block.start, block.end);
        return {
            index,
            oldStart,
            removed: part.filter((op) => op.kind === "del").map((op) => strip(op.text)),
            added: part.filter((op) => op.kind === "add").map((op) => strip(op.text)),
            before: lead,
            after: trail
        };
    });
}

/**
 * `before` with only the hunks in `kept` applied: a kept hunk's lines are the
 * new ones, any other keeps the old. Every hunk kept is `after`, none is
 * `before`.
 */
export function applyHunks(before: string, after: string, kept: ReadonlySet<number>): string {
    const ops = lineOps(rawLines(before), rawLines(after));
    const blocks = changeBlocks(ops.map((op) => op.kind));
    const out: string[] = [];
    let at = 0;
    blocks.forEach((block, index) => {
        for (; at < block.start; at++) out.push(ops[at]!.text);
        const keep = kept.has(index);
        for (const op of ops.slice(block.start, block.end)) if (op.kind === (keep ? "add" : "del")) out.push(op.text);
        at = block.end;
    });
    for (; at < ops.length; at++) out.push(ops[at]!.text);
    return out.join("\n");
}

/** Whether an edit can be offered hunk by hunk: both sides within bounds,
 *  and no more hunks than a prompt shows. */
export function offersHunks(diff: HunkDiff): boolean {
    const before = diff.before ?? "";
    if (before.length + diff.after.length > HUNK_TEXT_MOST) return false;
    const count = splitHunks(before, diff.after).length;
    return count > 1 && count <= HUNKS_MOST;
}

/** The two sides of the edit a permission request asks for, from its tool
 *  call; `fileBefore` is what Polaris's own agent sends with a Write
 *  (`file_before`), absent from anything else. */
function editSides(
    tool: string,
    input: Record<string, unknown>,
    fileBefore: unknown
): { path: string; before: string | null; after: string; field: "new_string" | "content" } | null {
    const path = typeof input.file_path === "string" ? input.file_path : null;
    if (!path) return null;
    if (tool === "Edit" && typeof input.old_string === "string" && typeof input.new_string === "string" && input.replace_all !== true)
        return { path, before: input.old_string, after: input.new_string, field: "new_string" };
    if (tool === "Write" && typeof input.content === "string" && (typeof fileBefore === "string" || fileBefore === null))
        return { path, before: fileBefore, after: input.content, field: "content" };
    return null;
}

/** The edit a permission request asks for, when it can be answered hunk by
 *  hunk; null otherwise. */
export function hunkDiffOf(tool: string, input: Record<string, unknown>, fileBefore: unknown): HunkDiff | null {
    const sides = editSides(tool, input, fileBefore);
    if (!sides) return null;
    const diff = { path: sides.path.slice(0, 4_096), before: sides.before, after: sides.after };
    return offersHunks(diff) ? diff : null;
}

/**
 * The input an Edit or Write runs with when only `kept` of its hunks are
 * kept, and the line the model reads about it; null when the tool cannot be
 * applied in part or every hunk was kept. `fileBefore` is a Write's file as
 * it stood when the prompt was shown (null for a new file).
 */
export function partialInput(
    tool: string,
    input: Record<string, unknown>,
    fileBefore: unknown,
    kept: readonly number[]
): { input: Record<string, unknown>; note: string } | null {
    const sides = editSides(tool, input, fileBefore);
    if (!sides) return null;
    const before = sides.before ?? "";
    const total = splitHunks(before, sides.after).length;
    const keep = new Set(kept.filter((index) => index < total));
    if (keep.size >= total) return null;
    return {
        input: { ...input, [sides.field]: applyHunks(before, sides.after, keep) },
        note: `The user kept ${keep.size} of the ${total} changes in this edit and rejected the rest; the file holds only the kept ones. Do not make the rejected changes again unless asked.`
    };
}

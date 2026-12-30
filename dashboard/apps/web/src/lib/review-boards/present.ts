/**
 * What the reader's screen is computed from: an anchor's excerpt, where a flow
 * diagram's nodes go, a module's share of the diff, the definition of a name,
 * and what has been seen. Pure.
 */

import type { BlockOf } from "./blocks";
import { globMatches } from "./diff/shape";
import type { SourceSelection } from "./anchors";
import { structuralDiff, splitLines, type DiffRow } from "./diff/structural";

/** Rows of a file an anchor points at, with a little around them. */
export function excerptRows(
    base: string | null,
    head: string | null,
    selection: SourceSelection,
    around = 2
): { rows: DiffRow[]; focus: [number, number] } | null {
    // A file that was only quoted, or has one side, has no diff to draw.
    const rows: DiffRow[] =
        base !== null && head !== null
            ? structuralDiff(base, head, selection.file)
            : splitLines((head ?? base) || "").map((_, index) =>
                  head !== null
                      ? { kind: base === null ? "added" : "same", head: index + 1 }
                      : { kind: "removed", base: index + 1 }
              );
    const at = (side: "base" | "head", line: number) => rows.findIndex((row) => row[side] === line);
    const from = at(selection.start.side, selection.start.line);
    if (from < 0) return null;
    const last = at(selection.end.side, selection.end.line);
    const to = last < from ? from : last;
    const first = Math.max(0, from - around);
    return { rows: rows.slice(first, to + around + 1), focus: [from - first, to - first] };
}

export interface FlowPosition {
    readonly key: string;
    readonly layer: number;
    readonly order: number;
}

/**
 * Layers for a flow diagram: a node sits one past the furthest node leading to
 * it, edges that would close a loop aside.
 */
export function flowLayout(keys: readonly string[], edges: readonly { from: string; to: string }[]): FlowPosition[] {
    const out = new Map<string, string[]>(keys.map((key) => [key, []]));
    for (const edge of edges) out.get(edge.from)?.push(edge.to);
    const back = new Set<string>();
    const state = new Map<string, 1 | 2>();
    const order: string[] = [];
    const visit = (key: string) => {
        state.set(key, 1);
        for (const next of out.get(key) ?? []) {
            if (state.get(next) === 1) back.add(`${key}\u0000${next}`);
            else if (!state.has(next)) visit(next);
        }
        state.set(key, 2);
        order.unshift(key);
    };
    for (const key of keys) if (!state.has(key)) visit(key);
    const layer = new Map<string, number>(keys.map((key) => [key, 0]));
    for (const key of order)
        for (const next of out.get(key) ?? [])
            if (!back.has(`${key}\u0000${next}`)) layer.set(next, Math.max(layer.get(next)!, layer.get(key)! + 1));
    const filled = new Map<number, number>();
    return keys.map((key) => {
        const at = layer.get(key)!;
        const place = filled.get(at) ?? 0;
        filled.set(at, place + 1);
        return { key, layer: at, order: place };
    });
}

export function moduleCounts(
    modules: BlockOf<"software_map">["modules"],
    files: readonly { path: string; additions: number; deletions: number }[]
): Map<string, { additions: number; deletions: number; files: string[] }> {
    const totals = new Map(
        modules.map((module) => [module.key, { additions: 0, deletions: 0, files: [] as string[] }])
    );
    const parents = new Map(modules.map((module) => [module.key, module.parent]));
    for (const file of files) {
        for (const module of modules) {
            const inside = module.paths.some((path) =>
                path.endsWith("/") ? file.path.startsWith(path) : path === file.path || globMatches(path, file.path)
            );
            if (!inside) continue;
            // A module's share counts for every module around it.
            const seen = new Set<string>();
            for (let key: string | undefined = module.key; key && !seen.has(key); key = parents.get(key)) {
                seen.add(key);
                const total = totals.get(key)!;
                if (total.files.includes(file.path)) continue;
                total.files.push(file.path);
                total.additions += file.additions;
                total.deletions += file.deletions;
            }
        }
    }
    return totals;
}

/** Lines that declare `name`, across the board's files: go to definition
 *  without a language server. */
export function definitionsOf(
    name: string,
    files: readonly { path: string; text: string }[]
): { path: string; line: number; text: string }[] {
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) return [];
    const word = name.replace(/\$/g, "\\$");
    const declares = new RegExp(
        `\\b(?:function\\*?|class|interface|type|enum|struct|trait|fn|func|def|const|let|var|model|module)\\s+(?:\\([^)]*\\)\\s*)?${word}(?![\\w$])|^\\s*(?:(?:public|private|protected|static|async|export)\\s+)*${word}\\s*\\([^)]*\\)\\s*(?::[^={]+)?\\{`
    );
    const found: { path: string; line: number; text: string }[] = [];
    for (const file of files) {
        splitLines(file.text).forEach((text, index) => {
            if (found.length < 20 && declares.test(text))
                found.push({ path: file.path, line: index + 1, text: text.trim().slice(0, 200) });
        });
    }
    return found;
}

/** A file is seen at a given version of its text: a change unsees it. */
export function fileKey(path: string, additions: number, deletions: number): string {
    return `file:${path}:${additions}:${deletions}`;
}

export function coverage(
    blockIds: readonly string[],
    files: readonly { path: string; additions: number; deletions: number; status: string }[],
    viewed: readonly string[]
): { blocks: [number, number]; files: [number, number] } {
    const seen = new Set(viewed);
    const changed = files.filter((file) => file.status !== "context");
    return {
        blocks: [blockIds.filter((id) => seen.has(`block:${id}`)).length, blockIds.length],
        files: [
            changed.filter((file) => seen.has(fileKey(file.path, file.additions, file.deletions))).length,
            changed.length
        ]
    };
}

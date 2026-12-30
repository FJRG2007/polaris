/**
 * Diff lenses: a named part of the change ("the schema", "the retry path"), by
 * file patterns or source ranges, so a large review is read one concern at a
 * time.
 */

import { z } from "zod";
import { anchorSchema } from "./blocks";
import { globMatches } from "./diff/shape";
import type { DiffRow } from "./diff/structural";
import { parseAnchor, type Side } from "./anchors";

export const lensTargetSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("files"), patterns: z.array(z.string().trim().min(1).max(300)).min(1).max(200) }).strict(),
    z.object({ kind: z.literal("ranges"), sources: z.array(anchorSchema).min(1).max(500) }).strict()
]);

export const lensSchema = z
    .object({
        id: z.string().min(1).max(64),
        title: z.string().trim().min(1).max(200),
        targets: z.array(lensTargetSchema).min(1).max(100)
    })
    .strict();

export type Lens = z.infer<typeof lensSchema>;

export const MAX_LENSES = 30;

/** What a lens shows of one file: all of it, the named line ranges, or nothing. */
export function lensRanges(lens: Lens, path: string): "all" | { side: Side; from: number; to: number }[] | null {
    const ranges: { side: Side; from: number; to: number }[] = [];
    for (const target of lens.targets) {
        if (target.kind === "files") {
            if (target.patterns.some((pattern) => globMatches(pattern, path))) return "all";
            continue;
        }
        for (const source of target.sources) {
            const at = parseAnchor(source)!;
            if (at.file !== path) continue;
            if (at.start.side === at.end.side)
                ranges.push({ side: at.start.side, from: at.start.line, to: at.end.line });
            else
                ranges.push(
                    { side: at.start.side, from: at.start.line, to: at.start.line },
                    { side: at.end.side, from: at.end.line, to: at.end.line }
                );
        }
    }
    return ranges.length ? ranges : null;
}

export function rowInRanges(row: DiffRow, ranges: readonly { side: Side; from: number; to: number }[]): boolean {
    return ranges.some((range) => {
        const line = row[range.side];
        return line !== undefined && line >= range.from && line <= range.to;
    });
}

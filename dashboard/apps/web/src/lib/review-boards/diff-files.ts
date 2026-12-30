/** A board's files as the Changes tab reads them. Server-only. */

import { z } from "zod";
import { structuralDiff } from "./diff/structural";
import { classifyFile, foldRows, type DiffSettings } from "./diff/shape";
import { boardFiles } from "./store";

const summaryList = z.array(z.object({ start: z.number(), end: z.number(), text: z.string() }));

export async function diffFiles(boardId: string, paths: string[], settings: DiffSettings) {
    const files = await boardFiles(boardId, paths);
    return files.map((file) => {
        const rows = structuralDiff(file.base ?? "", file.head ?? "", file.path);
        return {
            path: file.path,
            base: file.base,
            head: file.head,
            rows,
            folds: foldRows(rows, file.base ?? "", file.head ?? "", settings),
            summaries: summaryList.catch([]).parse(file.summaries),
            ...classifyFile(
                { path: file.path, status: file.status as "modified", base: file.base, head: file.head },
                settings
            )
        };
    });
}

export type DiffFile = Awaited<ReturnType<typeof diffFiles>>[number];

export async function fileSides(boardId: string, paths: string[]) {
    const files = await boardFiles(boardId, paths);
    return files.map((file) => ({ path: file.path, base: file.base, head: file.head }));
}

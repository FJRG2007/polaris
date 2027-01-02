/**
 * What running a notebook's cells looks like to the screen and to the server:
 * the steps, the state its process keeps, and putting results and edits back
 * into the notebook's text. Pure.
 */

import { z } from "zod";
import { MAX_CELLS } from "./notebook";

/** The longest a cell may be to run or be edited here. */
export const MAX_CELL_SOURCE = 100_000;

export const notebookStepSchema = z.discriminatedUnion("do", [
    z.object({
        do: z.literal("run"),
        cells: z
            .array(
                z.object({
                    id: z.string().regex(/^\d{1,4}$/),
                    source: z.string().max(MAX_CELL_SOURCE)
                })
            )
            .min(1)
            .max(MAX_CELLS)
    }),
    z.object({ do: z.literal("interrupt") }),
    z.object({ do: z.literal("restart") })
]);
export type NotebookStep = z.infer<typeof notebookStepSchema>;

const cellSchema = z.object({
    state: z.enum(["waiting", "running", "done", "failed"]),
    count: z.number().int().nullable(),
    /** What it ran, so a result is not shown under a cell edited since. */
    source: z.string(),
    turn: z.number().int(),
    /** As the notebook format writes them. */
    outputs: z.array(z.record(z.string(), z.unknown()))
});
const runSchema = z.object({
    /** Another one after a restart. */
    kernel: z.string().max(100),
    turn: z.number().int(),
    running: z.string().nullable(),
    queue: z.array(z.string()),
    /** By the place of the cell in the notebook. */
    cells: z.record(z.string(), cellSchema)
});
export type CellRun = z.infer<typeof cellSchema>;
export type NotebookRun = z.infer<typeof runSchema>;

export type NotebookAnswer =
    | { readonly ok: true; readonly may: boolean; readonly run: NotebookRun | null }
    | { readonly ok: false; readonly problem: "path" | "unreachable" | "missing" };

export function readRun(text: string): NotebookRun | null {
    try {
        return runSchema.parse(JSON.parse(text));
    } catch {
        return null;
    }
}

/** What is known with what came since: another process starts afresh. */
export function mergeRun(known: NotebookRun | null, next: NotebookRun): NotebookRun {
    if (known?.kernel !== next.kernel) return next;
    return { ...next, cells: { ...known.cells, ...next.cells } };
}

export const isBusy = (run: NotebookRun | null) =>
    Boolean(run && (run.running !== null || run.queue.length > 0));

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** The notebook's text with its cells changed, written as it was written. */
function changed(text: string, work: (cells: unknown[], book: Json) => void): string {
    const book: unknown = JSON.parse(text);
    if (!isObject(book) || !Array.isArray(book.cells)) return text;
    work(book.cells, book);
    const indent = /^\{\r?\n([ \t]+)/.exec(text)?.[1] ?? (text.includes("\n") ? " " : undefined);
    const next = JSON.stringify(book, null, indent);
    return /\n$/.test(text) ? `${next}\n` : next;
}

/** Lines that keep their breaks, as the format stores text. */
const asLines = (source: string): string[] => source.match(/[^\n]*\n|[^\n]+$/g) ?? [];

const sourceOf = (cell: Json): string =>
    Array.isArray(cell.source) ? cell.source.join("") : String(cell.source ?? "");

export function withSource(text: string, index: number, source: string): string {
    return changed(text, (cells) => {
        const cell = cells[index];
        if (isObject(cell)) cell.source = asLines(source);
    });
}

export function withoutCell(text: string, index: number): string {
    return changed(text, (cells) => {
        cells.splice(index, 1);
    });
}

/** With an empty cell at `index`. `id` is only written where the format has them. */
export function withCell(
    text: string,
    index: number,
    kind: "code" | "markdown",
    id: string
): string {
    return changed(text, (cells, book) => {
        const minor = Number(book.nbformat_minor ?? 0);
        const named = Number(book.nbformat) > 4 || (Number(book.nbformat) === 4 && minor >= 5);
        cells.splice(index, 0, {
            cell_type: kind,
            ...(kind === "code" ? { execution_count: null } : {}),
            ...(named ? { id } : {}),
            metadata: {},
            ...(kind === "code" ? { outputs: [] } : {}),
            source: []
        });
    });
}

/** With what the cells that finished showed. The same text when nothing did. */
export function withResults(text: string, run: NotebookRun): string {
    let any = false;
    const next = changed(text, (cells) => {
        for (const [id, result] of Object.entries(run.cells)) {
            const cell = cells[Number(id)];
            if (!isObject(cell) || cell.cell_type !== "code") continue;
            if (result.state !== "done" && result.state !== "failed") continue;
            if (sourceOf(cell) !== result.source) continue;
            if (
                cell.execution_count === result.count &&
                JSON.stringify(cell.outputs) === JSON.stringify(result.outputs)
            )
                continue;
            cell.execution_count = result.count;
            cell.outputs = result.outputs;
            any = true;
        }
    });
    return any ? next : text;
}

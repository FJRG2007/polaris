/**
 * A Jupyter notebook as the screen draws it. The file is whatever is in
 * the checkout, so every part is checked and the whole of it is bounded.
 */

import { z } from "zod";

export const MAX_CELLS = 500;
const MAX_TEXT = 20_000;
const MAX_OUTPUTS = 50;
const MAX_IMAGE = 2_000_000;

export type Output =
    | { kind: "text"; text: string; error: boolean }
    | { kind: "image"; src: string }
    /** Not sanitized yet: the view does that before drawing it. */
    | { kind: "html"; html: string };

export interface Cell {
    kind: "code" | "markdown" | "raw";
    source: string;
    /** Longer than is shown, so not to be changed or run from here. */
    cut?: true;
    /** The execution count, when the cell has been run. */
    count: number | null;
    outputs: Output[];
}

export interface Notebook {
    language: string;
    cells: Cell[];
    /** Cells left out of a notebook past the bound. */
    cut: number;
}

const lines = z.union([z.string(), z.array(z.string())]);
const joined = (value: unknown): string => {
    const parsed = lines.safeParse(value);
    if (!parsed.success) return "";
    return Array.isArray(parsed.data) ? parsed.data.join("") : parsed.data;
};
const cut = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n...` : text);
/** Terminal colors, which a traceback is full of. */
// eslint-disable-next-line no-control-regex
const plain = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");

const rawOutput = z.object({
    output_type: z.string(),
    text: z.unknown().optional(),
    data: z.record(z.string(), z.unknown()).optional(),
    traceback: z.unknown().optional(),
    ename: z.string().optional(),
    evalue: z.string().optional()
});

const rawNotebook = z.object({
    cells: z.array(
        z.object({
            cell_type: z.string(),
            source: z.unknown().optional(),
            execution_count: z.number().int().nullable().optional(),
            outputs: z.array(z.unknown()).optional()
        })
    ),
    metadata: z
        .object({ language_info: z.object({ name: z.string() }).partial().optional() })
        .optional()
});

function outputOf(value: unknown): Output | null {
    const parsed = rawOutput.safeParse(value);
    if (!parsed.success) return null;
    const out = parsed.data;
    if (out.output_type === "error") {
        const trace = Array.isArray(out.traceback) ? out.traceback.map(String).join("\n") : "";
        return {
            kind: "text",
            error: true,
            text: cut(plain(trace || `${out.ename ?? ""}: ${out.evalue ?? ""}`))
        };
    }
    for (const type of ["image/png", "image/jpeg"]) {
        const base64 = joined(out.data?.[type]).replace(/\s/g, "");
        if (base64 && base64.length <= MAX_IMAGE && /^[A-Za-z0-9+/]+=*$/.test(base64))
            return { kind: "image", src: `data:${type};base64,${base64}` };
    }
    const html = joined(out.data?.["text/html"]);
    if (html && html.length <= MAX_TEXT * 5) return { kind: "html", html };
    const text = joined(out.text) || joined(out.data?.["text/plain"]);
    return text ? { kind: "text", error: false, text: cut(plain(text)) } : null;
}

/** What a cell showed, as the format writes it. */
export function outputsOf(values: readonly unknown[]): Output[] {
    return values
        .slice(0, MAX_OUTPUTS)
        .map(outputOf)
        .filter((output): output is Output => output !== null);
}

/** The notebook in `text`, or null when it is not one. */
export function parseNotebook(text: string): Notebook | null {
    let json: unknown;
    try {
        json = JSON.parse(text);
    } catch {
        return null;
    }
    const parsed = rawNotebook.safeParse(json);
    if (!parsed.success) return null;
    const { cells, metadata } = parsed.data;
    return {
        language: metadata?.language_info?.name?.slice(0, 40) ?? "",
        cut: Math.max(0, cells.length - MAX_CELLS),
        cells: cells.slice(0, MAX_CELLS).map((cell) => ({
            kind:
                cell.cell_type === "code" || cell.cell_type === "markdown" ? cell.cell_type : "raw",
            source: cut(joined(cell.source)),
            ...(joined(cell.source).length > MAX_TEXT ? { cut: true as const } : {}),
            count: cell.execution_count ?? null,
            outputs: outputsOf(cell.outputs ?? [])
        }))
    };
}

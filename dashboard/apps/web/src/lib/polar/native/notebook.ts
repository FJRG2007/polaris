/**
 * Jupyter notebooks for the native engine: `Read` shows a notebook's cells
 * with their outputs, and `NotebookEdit` replaces, inserts or deletes one cell
 * by its id (https://code.claude.com/docs/en/tools-reference#notebookedit-tool-behavior).
 *
 * A cell's id is its nbformat `id` (4.5 and later); a notebook from before
 * that has none, so a cell is named `cell-N` by its position, as Claude Code
 * names it. Replacing a code cell clears its execution count and outputs. The
 * file is written back with Jupyter's own one-space indent.
 *
 * Imports only types from `tools.ts`, which lists these tools. Server-free.
 */

import { z } from "zod";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { NativeTool, ToolOutput } from "@/lib/polar/native/tools";
import { confineIn } from "@/lib/polar/native/paths";

/** A notebook whose cells come to more than this is refused whole. */
export const NOTEBOOK_MAX_CHARS = 256 * 1024;
/** The longest single output shown for a cell. */
const OUTPUT_MAX_CHARS = 4_000;

const fail = (text: string): ToolOutput => ({ text, isError: true });

const sourceSchema = z.union([z.string(), z.array(z.string())]).default("");
const cellSchema = z
    .object({
        id: z.string().optional(),
        cell_type: z.string(),
        source: sourceSchema,
        outputs: z.array(z.record(z.string(), z.unknown())).optional(),
        execution_count: z.number().int().nullable().optional()
    })
    .passthrough();
const notebookSchema = z
    .object({
        cells: z.array(cellSchema).max(10_000),
        nbformat: z.number().int().default(4),
        nbformat_minor: z.number().int().default(0)
    })
    .passthrough();

type Notebook = z.infer<typeof notebookSchema>;
type Cell = z.infer<typeof cellSchema>;

export function parseNotebook(text: string): Notebook | null {
    try {
        const parsed = notebookSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

const joined = (source: Cell["source"]): string => (Array.isArray(source) ? source.join("") : source);

export function cellIdOf(cell: Cell, index: number): string {
    return cell.id?.trim() || `cell-${index}`;
}

/** nbformat's line-split source: every line but the last keeps its newline. */
function splitSource(text: string): string[] {
    if (text === "") return [];
    const lines = text.split("\n");
    return lines.map((line, index) => (index < lines.length - 1 ? `${line}\n` : line)).filter((line) => line !== "");
}

function outputText(output: Record<string, unknown>): string {
    const kind = output.output_type;
    const text = (value: unknown) => (Array.isArray(value) ? value.join("") : typeof value === "string" ? value : "");
    if (kind === "stream") return text(output.text);
    if (kind === "error") return `${String(output.ename ?? "Error")}: ${String(output.evalue ?? "")}`;
    const data = (output.data ?? {}) as Record<string, unknown>;
    const plain = text(data["text/plain"]);
    const media = Object.keys(data).filter((type) => type.startsWith("image/"));
    return [plain, ...media.map((type) => `[${type} output]`)].filter(Boolean).join("\n");
}

/** The notebook as the model reads it, or an error when it is too large. */
export function renderNotebook(file: string, notebook: Notebook): ToolOutput {
    const language =
        ((notebook.metadata as { language_info?: { name?: unknown } } | undefined)?.language_info?.name as string | undefined) ?? "python";
    const parts = notebook.cells.map((cell, index) => {
        const outputs = (cell.outputs ?? [])
            .map(outputText)
            .filter(Boolean)
            .map((text) => (text.length > OUTPUT_MAX_CHARS ? `${text.slice(0, OUTPUT_MAX_CHARS)}\n[output cut]` : text));
        const type = cell.cell_type === "code" ? "" : `<cell_type>${cell.cell_type}</cell_type>`;
        const body = `<cell id="${cellIdOf(cell, index)}">${type}${joined(cell.source)}</cell id="${cellIdOf(cell, index)}">`;
        return outputs.length ? `${body}\n<outputs>\n${outputs.join("\n")}\n</outputs>` : body;
    });
    const text = parts.join("\n\n");
    if (text.length > NOTEBOOK_MAX_CHARS) {
        return fail(
            `${file} has ${notebook.cells.length} cells coming to more than ${NOTEBOOK_MAX_CHARS / 1024} KB. Read a slice of its cells with a shell command, such as jq '.cells[0:10]'.`
        );
    }
    return { text: notebook.cells.length ? `Notebook language: ${language}\n\n${text}` : `${file} is a notebook with no cells.` };
}

const editInput = z.object({
    notebook_path: z.string().min(1).describe("The absolute path of the notebook (.ipynb) to change."),
    cell_id: z.string().optional().describe("The cell to change; for insert, the new cell goes after it, or first when absent."),
    new_source: z.string().describe("The cell's new source."),
    cell_type: z.enum(["code", "markdown"]).optional().describe("Required for insert; otherwise the cell keeps its type."),
    edit_mode: z.enum(["replace", "insert", "delete"]).optional().describe("Defaults to replace.")
});

export const notebookEditTool: NativeTool<z.infer<typeof editInput>> = {
    name: "NotebookEdit",
    description: [
        "Completely replaces the contents of a specific cell in a Jupyter notebook (.ipynb file) with new source. Jupyter notebooks are interactive documents that combine code, text, and visualizations, commonly used for data analysis and scientific computing.",
        "The notebook_path parameter must be an absolute path, not a relative path. The cell_id is the id the Read output shows for the cell (cell-N for a notebook from before cell ids).",
        "Use edit_mode=insert to add a new cell after the cell with cell_id (at the start when cell_id is omitted); it needs cell_type. Use edit_mode=delete to delete the cell with cell_id.",
        "Read the notebook first. Replacing a code cell clears its execution count and saved outputs."
    ].join("\n"),
    schema: editInput,
    gate: "edit",
    writes: true,
    async run(input, { ws, state }) {
        const where = await confineIn(ws, state, input.notebook_path, "write");
        if ("error" in where) return fail(where.error);
        const file = where.path;
        if (path.extname(file) !== ".ipynb") return fail(`${file} is not a notebook; use Edit for other files.`);
        const info = await ws.stat(file);
        if (!info) return fail(`Notebook does not exist: ${file}`);
        if (!state.read.has(file)) return fail(`File has not been read yet. Read ${file} first before editing it.`);
        const raw = (await ws.readFile(file)).toString("utf8");
        if (raw.includes("�")) return fail(`${file} is not valid UTF-8; nothing was written.`);
        const notebook = parseNotebook(raw);
        if (!notebook) return fail(`${file} is not a notebook Jupyter can read.`);
        const mode = input.edit_mode ?? "replace";
        const at = input.cell_id === undefined ? -1 : notebook.cells.findIndex((cell, index) => cellIdOf(cell, index) === input.cell_id);
        if (input.cell_id !== undefined && at < 0) return fail(`No cell with id ${input.cell_id} in ${file}. Read the notebook again for the ids.`);
        if (mode !== "insert" && at < 0) return fail(`${mode} needs the cell_id of the cell to ${mode}.`);
        let summary: string;
        if (mode === "delete") {
            notebook.cells.splice(at, 1);
            summary = `Deleted cell ${input.cell_id}`;
        } else if (mode === "insert") {
            if (!input.cell_type) return fail("insert needs cell_type: code or markdown.");
            const withIds = notebook.nbformat > 4 || (notebook.nbformat === 4 && notebook.nbformat_minor >= 5);
            const id = withIds ? randomUUID().replace(/-/g, "").slice(0, 8) : undefined;
            const cell: Cell = {
                ...(id ? { id } : {}),
                cell_type: input.cell_type,
                metadata: {},
                source: splitSource(input.new_source),
                ...(input.cell_type === "code" ? { outputs: [], execution_count: null } : {})
            };
            notebook.cells.splice(at + 1, 0, cell);
            summary = `Inserted a ${input.cell_type} cell${id ? ` with id ${id}` : ` at position ${at + 1}`}`;
        } else {
            const cell = notebook.cells[at]!;
            const type = input.cell_type ?? (cell.cell_type === "markdown" ? "markdown" : cell.cell_type);
            cell.cell_type = type;
            cell.source = splitSource(input.new_source);
            if (type === "code") {
                cell.outputs = [];
                cell.execution_count = null;
            } else {
                delete cell.outputs;
                delete cell.execution_count;
            }
            summary = `Replaced cell ${input.cell_id}`;
        }
        await ws.writeFile(file, `${JSON.stringify(notebook, null, 1)}\n`);
        const after = await ws.stat(file);
        if (after) state.read.set(file, after.mtimeMs);
        return { text: `${summary} in ${file}.` };
    }
};

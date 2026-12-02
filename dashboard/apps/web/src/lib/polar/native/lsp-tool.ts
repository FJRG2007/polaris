/**
 * Claude Code's `LSP` tool for the native engine
 * (https://code.claude.com/docs/en/tools-reference#lsp-tool-behavior): jump to
 * a definition, find references, hover, list a file's symbols, search the
 * workspace's, find implementations, and trace calls - over the same language
 * servers the engine already starts for diagnostics after an edit
 * (`lsp.ts`), so nothing is installed and a checkout without a server for
 * the file gets an error that says so.
 *
 * Positions are 1-based, as an editor shows them and as Claude Code takes
 * them; the protocol's are 0-based. Results come back as `path:line:column`.
 *
 * Imports only types from `tools.ts`. Server-free.
 */

import { z } from "zod";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { LspClient } from "@/lib/polar/native/lsp";
import { editTooling } from "@/lib/polar/native/post-edit";
import type { NativeTool, ToolOutput } from "@/lib/polar/native/tools";
import { confineIn } from "@/lib/polar/native/paths";

export const LSP_REQUEST_MS = 20_000;
const RESULTS_MOST = 200;

export const LSP_OPERATIONS = [
    "goToDefinition",
    "findReferences",
    "hover",
    "documentSymbol",
    "workspaceSymbol",
    "goToImplementation",
    "prepareCallHierarchy",
    "incomingCalls",
    "outgoingCalls"
] as const;

const fail = (text: string): ToolOutput => ({ text, isError: true });

const SYMBOL_KINDS = [
    "", "File", "Module", "Namespace", "Package", "Class", "Method", "Property", "Field", "Constructor", "Enum", "Interface",
    "Function", "Variable", "Constant", "String", "Number", "Boolean", "Array", "Object", "Key", "Null", "EnumMember",
    "Struct", "Event", "Operator", "TypeParameter"
];

interface Position {
    line: number;
    character: number;
}
interface Range {
    start: Position;
}
interface Location {
    uri?: string;
    range?: Range;
    targetUri?: string;
    targetSelectionRange?: Range;
}

function where(uri: string | undefined, range: Range | undefined, root: string): string {
    if (!uri) return "(unknown place)";
    let file = uri;
    try {
        file = fileURLToPath(uri);
    } catch {
        // Not a file: address; shown as is.
    }
    const relative = path.relative(root, file);
    const shown = relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative : file;
    return range ? `${shown}:${range.start.line + 1}:${range.start.character + 1}` : shown;
}

function locations(result: unknown, root: string): string[] {
    const list = Array.isArray(result) ? result : result ? [result] : [];
    return (list as Location[]).map((entry) => where(entry.targetUri ?? entry.uri, entry.targetSelectionRange ?? entry.range, root));
}

function hoverText(result: unknown): string {
    const contents = (result as { contents?: unknown } | null)?.contents;
    const one = (value: unknown): string =>
        typeof value === "string" ? value : value && typeof value === "object" ? String((value as { value?: unknown }).value ?? "") : "";
    return (Array.isArray(contents) ? contents.map(one) : [one(contents)]).filter(Boolean).join("\n\n");
}

interface SymbolEntry {
    name: string;
    kind: number;
    range?: Range;
    selectionRange?: Range;
    location?: Location;
    children?: SymbolEntry[];
    containerName?: string;
}

function symbols(result: unknown, root: string, file: string | null, depth = 0, out: string[] = []): string[] {
    for (const entry of (Array.isArray(result) ? result : []) as SymbolEntry[]) {
        if (out.length >= RESULTS_MOST) break;
        const kind = SYMBOL_KINDS[entry.kind] ?? "Symbol";
        const place = entry.location ? where(entry.location.uri, entry.location.range, root) : where(file ? pathToFileURL(file).href : undefined, entry.selectionRange ?? entry.range, root);
        out.push(`${"  ".repeat(depth)}${entry.name} (${kind})${entry.containerName ? ` in ${entry.containerName}` : ""} - ${place}`);
        if (entry.children?.length) symbols(entry.children, root, file, depth + 1, out);
    }
    return out;
}

interface CallItem {
    name: string;
    kind: number;
    uri: string;
    selectionRange: Range;
}

const lspInput = z.object({
    operation: z.enum(LSP_OPERATIONS).describe("What to ask the language server."),
    filePath: z.string().min(1).describe("The file to ask about, absolute or relative."),
    line: z.number().int().min(1).describe("The line, 1-based, as an editor shows it."),
    character: z.number().int().min(1).describe("The column, 1-based, as an editor shows it."),
    query: z.string().max(500).optional().describe("The symbol name to search for; workspaceSymbol only, and always give it.")
});

export const lspTool: NativeTool<z.infer<typeof lspInput>> = {
    name: "LSP",
    description: [
        "Code intelligence from the project's language server: goToDefinition, findReferences, hover (type and docs), documentSymbol (a file's symbols),",
        "workspaceSymbol (search by name; give query), goToImplementation, prepareCallHierarchy, incomingCalls and outgoingCalls.",
        "Give filePath and a 1-based line and character on the symbol. Errors when the checkout has no language server for the file."
    ].join(" "),
    schema: lspInput,
    gate: "none",
    writes: false,
    async run(input, { ws, state, signal }) {
        const confined = await confineIn(ws, state, input.filePath, "read");
        if ("error" in confined) return fail(confined.error);
        const file = confined.path;
        const info = await ws.stat(file);
        if (info?.kind !== "file") return fail(`File does not exist: ${file}`);
        let client: LspClient | null;
        try {
            client = await editTooling(ws).lsp.clientForFile(file);
        } catch {
            client = null;
        }
        if (!client) return fail(`No language server is available for ${path.basename(file)} in this checkout.`);
        await client.check(file, (await ws.readFile(file)).toString("utf8"), signal, 0);
        const textDocument = { uri: pathToFileURL(file).href };
        const position = { line: input.line - 1, character: input.character - 1 };
        const ask = (method: string, params: unknown) => client!.request(method, params, LSP_REQUEST_MS);
        const root = state.cwd;
        try {
            switch (input.operation) {
                case "goToDefinition":
                case "goToImplementation":
                case "findReferences": {
                    const method = {
                        goToDefinition: "textDocument/definition",
                        goToImplementation: "textDocument/implementation",
                        findReferences: "textDocument/references"
                    }[input.operation];
                    const params = input.operation === "findReferences" ? { textDocument, position, context: { includeDeclaration: true } } : { textDocument, position };
                    const found = locations(await ask(method, params), root);
                    if (found.length === 0) return { text: "No results." };
                    const shown = found.slice(0, RESULTS_MOST);
                    return { text: `${shown.join("\n")}${found.length > shown.length ? `\n(${found.length - shown.length} more not shown)` : ""}` };
                }
                case "hover":
                    return { text: hoverText(await ask("textDocument/hover", { textDocument, position })) || "No hover information at that position." };
                case "documentSymbol": {
                    const found = symbols(await ask("textDocument/documentSymbol", { textDocument }), root, file);
                    return { text: found.length ? found.join("\n") : "No symbols in that file." };
                }
                case "workspaceSymbol": {
                    if (!input.query?.trim()) return fail("workspaceSymbol needs a query: the symbol name or part of it.");
                    const found = symbols(await ask("workspace/symbol", { query: input.query.trim() }), root, null);
                    return { text: found.length ? found.join("\n") : `No symbols match ${input.query}.` };
                }
                default: {
                    const items = ((await ask("textDocument/prepareCallHierarchy", { textDocument, position })) ?? []) as CallItem[];
                    if (!Array.isArray(items) || items.length === 0) return { text: "No callable symbol at that position." };
                    if (input.operation === "prepareCallHierarchy") {
                        return { text: items.map((item) => `${item.name} (${SYMBOL_KINDS[item.kind] ?? "Symbol"}) - ${where(item.uri, item.selectionRange, root)}`).join("\n") };
                    }
                    const incoming = input.operation === "incomingCalls";
                    const calls = ((await ask(incoming ? "callHierarchy/incomingCalls" : "callHierarchy/outgoingCalls", { item: items[0] })) ?? []) as {
                        from?: CallItem;
                        to?: CallItem;
                    }[];
                    const lines = calls
                        .map((call) => (incoming ? call.from : call.to))
                        .filter((item): item is CallItem => Boolean(item))
                        .slice(0, RESULTS_MOST)
                        .map((item) => `${item.name} (${SYMBOL_KINDS[item.kind] ?? "Symbol"}) - ${where(item.uri, item.selectionRange, root)}`);
                    return { text: lines.length ? lines.join("\n") : incoming ? "Nothing calls it." : "It calls nothing." };
                }
            }
        } catch (error) {
            if (signal.aborted) throw error;
            return fail(`The language server could not answer ${input.operation}: ${(error as Error).message}`);
        }
    }
};

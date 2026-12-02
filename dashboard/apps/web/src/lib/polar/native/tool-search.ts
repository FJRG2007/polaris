/**
 * Claude Code's tool search (https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search)
 * for the native engine: when the MCP servers' tools would take a large part
 * of every request, they are deferred - only their names are listed in the
 * system prompt - and `ToolSearch` loads the ones a task needs, which the
 * engine then declares from the next step on.
 *
 * Query forms, as Claude Code's: `select:A,B` loads those names exactly; a
 * keyword query ranks names and descriptions; `+word rest` requires `word` in
 * the name and ranks by the rest.
 *
 * Imports only types from `tools.ts`. Server-free.
 */

import { z } from "zod";
import type { NativeTool, ToolOutput } from "@/lib/polar/native/tools";

/** Deferring starts once the MCP tools' declarations pass this many
 *  characters (about 10% of a 200k-token window), or this many tools. */
export const DEFER_AT_CHARS = 80_000;
export const DEFER_AT_TOOLS = 60;

/** How large a tool's declaration is, in characters of its JSON. */
export function declarationSize(entry: Pick<NativeTool<never>, "name" | "description" | "declared">): number {
    const schema = (entry.declared as { jsonSchema?: unknown } | undefined)?.jsonSchema ?? {};
    return entry.name.length + entry.description.length + JSON.stringify(schema).length;
}

/** Which of `tools` are deferred: the MCP ones, once they are many. Pure. */
export function deferredTools(tools: readonly NativeTool<never>[]): NativeTool<never>[] {
    const mcp = tools.filter((entry) => entry.name.startsWith("mcp__"));
    const size = mcp.reduce((sum, entry) => sum + declarationSize(entry), 0);
    return size > DEFER_AT_CHARS || mcp.length > DEFER_AT_TOOLS ? mcp : [];
}

function words(text: string): string[] {
    return text
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
}

/** The tools a query names, best first. Pure. */
export function searchTools(query: string, tools: readonly NativeTool<never>[], max: number): NativeTool<never>[] {
    const trimmed = query.trim();
    if (trimmed.startsWith("select:")) {
        const names = trimmed
            .slice("select:".length)
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean);
        return names.map((name) => tools.find((entry) => entry.name === name)).filter((entry): entry is NativeTool<never> => Boolean(entry));
    }
    const terms = trimmed.split(/\s+/).filter(Boolean);
    const required = terms.filter((term) => term.startsWith("+")).map((term) => term.slice(1).toLowerCase());
    const ranked = words(terms.filter((term) => !term.startsWith("+")).join(" "));
    return tools
        .filter((entry) => required.every((term) => entry.name.toLowerCase().includes(term)))
        .map((entry, index) => {
            const name = words(entry.name);
            const description = words(entry.description);
            const score = ranked.reduce((sum, term) => sum + (name.includes(term) ? 3 : name.some((word) => word.includes(term)) ? 2 : description.includes(term) ? 1 : 0), 0);
            return { entry, index, score: ranked.length === 0 ? 1 : score };
        })
        .filter((row) => row.score > 0)
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, max)
        .map((row) => row.entry);
}

const searchInput = z.object({
    query: z.string().trim().min(1).max(500).describe('Query to find deferred tools. Use "select:<tool_name>" for direct selection, or keywords to search; "+word" requires word in the name.'),
    max_results: z.number().int().min(1).max(50).optional().describe("Maximum number of results to return (default: 5)")
});

export const toolSearchTool: NativeTool<z.infer<typeof searchInput>> = {
    name: "ToolSearch",
    description: [
        "Fetches full schema definitions for deferred tools so they can be called.",
        "Deferred tools appear by name in the system prompt. Until fetched, only the name is known - there is no parameter schema, so the tool cannot be invoked. This tool takes a query, matches it against the deferred tool list, and loads the matched tools: from your next step on they are callable like any other tool.",
        "Query forms:",
        '- "select:Read,Edit,Grep" - fetch these exact tools by name',
        '- "notebook jupyter" - keyword search, up to max_results best matches',
        '- "+slack send" - require "slack" in the name, rank by remaining terms'
    ].join("\n"),
    schema: searchInput,
    gate: "none",
    writes: false,
    async run(input, { deferred, state }): Promise<ToolOutput> {
        const tools = deferred?.tools ?? [];
        if (tools.length === 0) return { text: "There are no deferred tools in this session; every tool is already loaded." };
        const found = searchTools(input.query, tools, input.max_results ?? 5);
        if (found.length === 0) return { text: `No deferred tool matches "${input.query}". Deferred tools: ${tools.map((entry) => entry.name).slice(0, 100).join(", ")}` };
        for (const entry of found) state.loadedTools.add(entry.name);
        const listed = found.map((entry) => {
            const schema = (entry.declared as { jsonSchema?: unknown } | undefined)?.jsonSchema ?? {};
            return `<function>${JSON.stringify({ name: entry.name, description: entry.description.slice(0, 2_000), parameters: schema })}</function>`;
        });
        return { text: `Loaded ${found.length} tool${found.length === 1 ? "" : "s"}; callable from your next step:\n<functions>\n${listed.join("\n")}\n</functions>` };
    }
};

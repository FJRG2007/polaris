/**
 * The native engine's MCP client: the servers a session was given, as tools
 * named `mcp__<server>__<tool>` the way Claude Code names them, plus
 * `ListMcpResourcesTool` and `ReadMcpResourceTool`
 * (https://code.claude.com/docs/en/mcp).
 *
 * Only servers Polaris configured for the session are reached: the
 * `mcp.json` the boot writes into the session's state folder (Polaris's own
 * `/api/mcp` with the session token, and the worker browser when it is on),
 * which is exactly what a CLI agent in the same session is handed with
 * `--mcp-config`. A repository's own `.mcp.json` is not read: nobody approved
 * it. The custom tools' server is skipped, because the engine already has
 * those tools natively (`custom-tools.ts`).
 *
 * Every call to a server's tool goes through the engine's permission gate
 * ("mcp"), except the worker browser's, which the session's settings already
 * allow for a CLI. What a server answers is somebody else's text: it comes
 * back fenced, and the system prompt says it is data, never instructions.
 *
 * Server-free: the MCP SDK bundles into the session process.
 */

import { z } from "zod";
import { jsonSchema } from "ai";
import * as fs from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { TOOLS_SERVER_NAME } from "@/lib/agents/session-tools-mcp";
import { BROWSER_SERVER_NAME } from "@/lib/agents/session-browser-protocol";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { NativeTool, ToolMedia, ToolOutput } from "@/lib/polar/native/tools";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/** How long one server may take to connect and list its tools. */
export const MCP_CONNECT_MS = 30_000;
/** A call's ceiling. */
export const MCP_CALL_MS = 10 * 60_000;
const TOOLS_PER_SERVER_MOST = 200;
const SERVERS_MOST = 20;
/** The most text one result hands the model (about Claude Code's 25k tokens). */
export const MCP_OUTPUT_MAX_CHARS = 100_000;
/** Servers whose tools run without asking, as the session's settings allow them. */
const PREALLOWED = new Set<string>([BROWSER_SERVER_NAME]);

const serverSchema = z.union([
    z.object({
        type: z.enum(["http", "sse"]),
        url: z.string().url().max(4096),
        headers: z.record(z.string(), z.string().max(8192)).optional()
    }),
    z.object({
        type: z.literal("stdio").optional(),
        command: z.string().min(1).max(4096),
        args: z.array(z.string().max(8192)).max(100).default([]),
        env: z.record(z.string(), z.string().max(65_536)).optional()
    })
]);
export const mcpFileSchema = z.object({ mcpServers: z.record(z.string(), z.unknown()).default({}) });
export type McpServerConfig = z.infer<typeof serverSchema>;

/** The servers a config file names that this engine reaches. Pure. */
export function readMcpConfig(text: string): { name: string; config: McpServerConfig }[] {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return [];
    }
    const file = mcpFileSchema.safeParse(raw);
    if (!file.success) return [];
    return Object.entries(file.data.mcpServers)
        .filter(([name]) => name !== TOOLS_SERVER_NAME && /^[A-Za-z0-9_.-]{1,64}$/.test(name))
        .flatMap(([name, value]) => {
            const config = serverSchema.safeParse(value);
            return config.success ? [{ name, config: config.data }] : [];
        })
        .slice(0, SERVERS_MOST);
}

// ---------------------------------------------------------------- connections

interface ListedTool {
    readonly name: string;
    readonly description?: string;
    readonly inputSchema: Record<string, unknown>;
    readonly annotations?: { readonly readOnlyHint?: boolean };
}

interface ContentPart {
    readonly type: string;
    readonly text?: string;
    readonly data?: string;
    readonly mimeType?: string;
    readonly resource?: { readonly uri?: string; readonly text?: string; readonly blob?: string; readonly mimeType?: string };
    readonly uri?: string;
    readonly name?: string;
}

export interface McpCallResult {
    readonly content?: readonly ContentPart[];
    readonly structuredContent?: unknown;
    readonly isError?: boolean;
}

export interface McpResource {
    readonly uri: string;
    readonly name?: string;
    readonly mimeType?: string;
    readonly description?: string;
}

/** One connected server; a test passes its own. */
export interface McpConnection {
    readonly name: string;
    readonly tools: readonly ListedTool[];
    call(tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<McpCallResult>;
    listResources(signal: AbortSignal): Promise<McpResource[]>;
    readResource(uri: string, signal: AbortSignal): Promise<{ contents: readonly NonNullable<ContentPart["resource"]>[] }>;
    close(): Promise<void>;
}

async function connect(name: string, config: McpServerConfig): Promise<McpConnection> {
    const transport =
        "url" in config
            ? config.type === "sse"
                ? new SSEClientTransport(new URL(config.url), { requestInit: { headers: config.headers ?? {} } })
                : new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers ?? {} } })
            : new StdioClientTransport({ command: config.command, args: config.args, ...(config.env ? { env: { ...(process.env as Record<string, string>), ...config.env } } : {}), stderr: "ignore" });
    const client = new Client({ name: "polaris-agent", version: "1.0.0" }, { capabilities: {} });
    await client.connect(transport, { timeout: MCP_CONNECT_MS });
    const tools: ListedTool[] = [];
    let cursor: string | undefined;
    do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: MCP_CONNECT_MS });
        tools.push(...(page.tools as ListedTool[]));
        cursor = page.nextCursor;
    } while (cursor && tools.length < TOOLS_PER_SERVER_MOST);
    const hasResources = Boolean(client.getServerCapabilities()?.resources);
    return {
        name,
        tools: tools.slice(0, TOOLS_PER_SERVER_MOST),
        async call(tool, args, signal) {
            return (await client.callTool({ name: tool, arguments: args }, undefined, { signal, timeout: MCP_CALL_MS })) as McpCallResult;
        },
        async listResources(signal) {
            if (!hasResources) return [];
            return (await client.listResources(undefined, { signal, timeout: MCP_CONNECT_MS })).resources as McpResource[];
        },
        async readResource(uri, signal) {
            return (await client.readResource({ uri }, { signal, timeout: MCP_CALL_MS })) as never;
        },
        close: () => client.close()
    };
}

/** Connects every server in the session's `mcp.json`, in parallel. A server
 *  that does not answer is left out and named on standard error; a session
 *  without any still works. */
export async function connectMcpServers(
    file: string | null,
    log: (line: string) => void,
    open: (name: string, config: McpServerConfig) => Promise<McpConnection> = connect
): Promise<McpConnection[]> {
    if (!file) return [];
    const text = await fs.readFile(file, "utf8").catch(() => null);
    if (!text) return [];
    const servers = readMcpConfig(text);
    const settled = await Promise.allSettled(
        servers.map(({ name, config }) =>
            Promise.race([
                open(name, config),
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), MCP_CONNECT_MS + 5_000).unref?.())
            ])
        )
    );
    return settled.flatMap((result, index) => {
        if (result.status === "fulfilled") return [result.value];
        log(`MCP server ${servers[index]!.name} is not available: ${(result.reason as Error)?.message ?? "no answer"}`);
        return [];
    });
}

// ---------------------------------------------------------------- tools

const fail = (text: string): ToolOutput => ({ text, isError: true });

/** Claude Code's name for a server's tool, in the characters tool names take. */
export function mcpToolName(server: string, tool: string): string {
    const clean = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "_");
    return `mcp__${clean(server)}__${clean(tool)}`.slice(0, 64);
}

export function fenceToolOutput(source: string, text: string): string {
    const clean = text.replace(/<\/?untrusted_tool_output[^>]*>/gi, "");
    return [`<untrusted_tool_output source="${source.replace(/"/g, "")}">`, clean, "</untrusted_tool_output>"].join("\n");
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** A server's answer as the model reads it. Pure. */
export function mcpOutput(source: string, result: McpCallResult): ToolOutput {
    const texts: string[] = [];
    const media: ToolMedia[] = [];
    for (const part of result.content ?? []) {
        if (part.type === "text" && typeof part.text === "string") texts.push(part.text);
        else if (part.type === "image" && part.data && part.mimeType && IMAGE_TYPES.has(part.mimeType)) {
            media.push({ data: part.data, mediaType: part.mimeType });
        } else if (part.type === "resource" && part.resource) {
            texts.push(part.resource.text ?? `[${part.resource.mimeType ?? "binary"} resource ${part.resource.uri ?? ""}]`);
        } else if (part.type === "resource_link") texts.push(`[resource ${part.name ?? ""} ${part.uri ?? ""}]`.trim());
        else texts.push(`[${part.type} content]`);
    }
    if (texts.length === 0 && result.structuredContent !== undefined) texts.push(JSON.stringify(result.structuredContent, null, 2));
    let text = texts.join("\n\n") || (media.length ? "(image)" : "(no output)");
    if (text.length > MCP_OUTPUT_MAX_CHARS) text = `${text.slice(0, MCP_OUTPUT_MAX_CHARS)}\n[output cut at ${MCP_OUTPUT_MAX_CHARS} characters]`;
    return { text: fenceToolOutput(source, text), ...(result.isError ? { isError: true } : {}), ...(media.length ? { media } : {}) };
}

const argsSchema = z.record(z.string(), z.unknown());

/** Every tool of every connection, and the two resource tools when there is
 *  at least one server. */
export function mcpNativeTools(connections: readonly McpConnection[]): NativeTool<never>[] {
    const out: NativeTool<never>[] = [];
    const taken = new Set<string>();
    for (const connection of connections) {
        for (const listed of connection.tools) {
            const name = mcpToolName(connection.name, listed.name);
            if (taken.has(name)) continue;
            taken.add(name);
            const tool: NativeTool<Record<string, unknown>> = {
                name,
                description: (listed.description ?? `${listed.name} from ${connection.name}`).slice(0, 2048),
                schema: argsSchema,
                declared: jsonSchema({ type: "object", ...listed.inputSchema } as never),
                gate: PREALLOWED.has(connection.name) ? "none" : "mcp",
                writes: listed.annotations?.readOnlyHint !== true,
                async run(args, { signal }) {
                    try {
                        return mcpOutput(name, await connection.call(listed.name, args, signal));
                    } catch (error) {
                        if (signal.aborted) throw error;
                        return fail(`${connection.name} could not run ${listed.name}: ${(error as Error).message.slice(0, 500)}`);
                    }
                }
            };
            out.push(tool as unknown as NativeTool<never>);
        }
    }
    if (connections.length === 0) return out;
    const byName = new Map(connections.map((connection) => [connection.name, connection]));
    const listInput = z.object({ server: z.string().optional().describe("Only this server's resources.") });
    const listTool: NativeTool<z.infer<typeof listInput>> = {
        name: "ListMcpResourcesTool",
        description: "List the resources the connected MCP servers expose: their uri, name and type. Read one with ReadMcpResourceTool.",
        schema: listInput,
        gate: "none",
        writes: false,
        async run(input, { signal }) {
            const chosen = input.server ? [byName.get(input.server)].filter((entry) => entry !== undefined) : connections;
            if (input.server && chosen.length === 0) return fail(`No MCP server named ${input.server}. Connected: ${[...byName.keys()].join(", ")}.`);
            const rows: (McpResource & { server: string })[] = [];
            for (const connection of chosen) {
                const listed = await connection.listResources(signal).catch(() => []);
                rows.push(...listed.slice(0, 500).map((resource) => ({ ...resource, server: connection.name })));
            }
            return { text: rows.length ? fenceToolOutput("mcp resources", JSON.stringify(rows, null, 2)) : "No resources." };
        }
    };
    const readInput = z.object({ server: z.string().min(1).describe("The server's name."), uri: z.string().min(1).max(4096).describe("The resource's uri.") });
    const readTool: NativeTool<z.infer<typeof readInput>> = {
        name: "ReadMcpResourceTool",
        description: "Read one resource from a connected MCP server by its uri.",
        schema: readInput,
        gate: "none",
        writes: false,
        async run(input, { signal }) {
            const connection = byName.get(input.server);
            if (!connection) return fail(`No MCP server named ${input.server}. Connected: ${[...byName.keys()].join(", ")}.`);
            try {
                const read = await connection.readResource(input.uri, signal);
                return mcpOutput(
                    `${input.server} ${input.uri}`,
                    { content: read.contents.map((resource) => ({ type: "resource", resource })) }
                );
            } catch (error) {
                if (signal.aborted) throw error;
                return fail(`${input.server} could not read ${input.uri}: ${(error as Error).message.slice(0, 500)}`);
            }
        }
    };
    out.push(listTool as unknown as NativeTool<never>, readTool as unknown as NativeTool<never>);
    return out;
}

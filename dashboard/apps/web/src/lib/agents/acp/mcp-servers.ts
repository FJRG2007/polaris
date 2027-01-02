/**
 * The session's tool servers (`mcp.json` in its state folder: Polaris's own
 * tools, the person's, the browser) as an agent in Chat is handed them when a
 * conversation opens. Claude Code's launcher passes it the file itself
 * (`CLAUDE_CHAT_SCRIPT`), so it is not handed them twice.
 *
 * The file holds the session's token: it is read into memory for the one
 * request and never logged.
 */

import { z } from "zod";
import type * as acp from "@agentclientprotocol/sdk";

const words = z.string().max(8192);
const serverSchema = z.union([
    z.object({
        type: z.literal("http"),
        url: z.string().url().max(8192),
        headers: z.record(words).default({})
    }),
    z.object({
        type: z.literal("stdio").optional(),
        command: words.min(1),
        args: z.array(words).max(100).default([]),
        env: z.record(words).default({})
    })
]);
const fileSchema = z.object({ mcpServers: z.record(z.unknown()).default({}) });
const MOST = 50;

const pairs = (values: Record<string, string>) => Object.entries(values).map(([name, value]) => ({ name, value }));

/** The servers a `mcp.json` names; none for a file that does not read. */
function serversOf(text: string): [string, z.infer<typeof serverSchema>][] {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return [];
    }
    const file = fileSchema.safeParse(raw);
    if (!file.success) return [];
    return Object.entries(file.data.mcpServers)
        .flatMap(([name, value]): [string, z.infer<typeof serverSchema>][] => {
            const server = serverSchema.safeParse(value);
            return server.success && /^[A-Za-z0-9_-]{1,64}$/.test(name) ? [[name, server.data]] : [];
        })
        .slice(0, MOST);
}

/** Them in the Agent Client Protocol's shape: one reached over HTTP only for an
 *  agent that said it can. Pure. */
export function acpMcpServers(text: string, http: boolean): acp.McpServer[] {
    return serversOf(text).flatMap(([name, server]): acp.McpServer[] => {
        if ("url" in server)
            return http ? [{ type: "http", name, url: server.url, headers: pairs(server.headers) }] : [];
        return [{ name, command: server.command, args: server.args, env: pairs(server.env) }];
    });
}

/** Them as settings of a Codex thread, one key each, so the servers of the
 *  person's own configuration stay beside them. Pure. */
export function codexMcpSettings(text: string): Record<string, unknown> {
    return Object.fromEntries(
        serversOf(text).map(([name, server]) => [
            `mcp_servers.${name}`,
            "url" in server
                ? { url: server.url, http_headers: server.headers }
                : { command: server.command, args: server.args, env: server.env }
        ])
    );
}

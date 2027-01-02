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

/** The servers a `mcp.json` names, in the protocol's shape: one reached over
 *  HTTP only for an agent that said it can. Nothing for a file that does not
 *  read. Pure. */
export function acpMcpServers(text: string, http: boolean): acp.McpServer[] {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return [];
    }
    const file = fileSchema.safeParse(raw);
    if (!file.success) return [];
    return Object.entries(file.data.mcpServers)
        .flatMap(([name, value]): acp.McpServer[] => {
            const server = serverSchema.safeParse(value);
            if (!server.success) return [];
            if ("url" in server.data)
                return http ? [{ type: "http", name, url: server.data.url, headers: pairs(server.data.headers) }] : [];
            const { command, args, env } = server.data;
            return [{ name, command, args, env: pairs(env) }];
        })
        .slice(0, MOST);
}

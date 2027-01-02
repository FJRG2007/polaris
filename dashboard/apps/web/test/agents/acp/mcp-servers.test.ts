import { describe, expect, it } from "vitest";
import { mcpConfig } from "@/lib/agents/session-hooks";
import { acpMcpServers, codexMcpSettings } from "@/lib/agents/acp/mcp-servers";

const FILE = JSON.stringify(
    mcpConfig("https://polaris.test/api/mcp", "fixture-token", {
        script: "/session/tools.cjs",
        url: "https://polaris.test/tools"
    })
);

describe("the session's tools in Chat", () => {
    it("are the ones its terminal gets", () => {
        const servers = acpMcpServers(FILE, true);
        expect(servers[0]).toEqual({
            type: "http",
            name: "polaris",
            url: "https://polaris.test/api/mcp",
            headers: [{ name: "Authorization", value: "Bearer fixture-token" }]
        });
        expect(servers[1]).toMatchObject({ command: "node", args: ["/session/tools.cjs"] });
    });

    it("leave out what the agent cannot reach", () => {
        expect(acpMcpServers(FILE, false).map((server) => server.name)).toEqual(["polaris-tools"]);
    });

    it("go to Codex as settings of the thread, one key each", () => {
        expect(codexMcpSettings(FILE)).toMatchObject({
            "mcp_servers.polaris": {
                url: "https://polaris.test/api/mcp",
                http_headers: { Authorization: "Bearer fixture-token" }
            },
            "mcp_servers.polaris-tools": { command: "node", args: ["/session/tools.cjs"] }
        });
    });

    it("are none for a file that does not read", () => {
        expect(acpMcpServers("", true)).toEqual([]);
        expect(acpMcpServers('{"mcpServers":{"x":{"type":"http","url":"nope"}}}', true)).toEqual([]);
    });
});

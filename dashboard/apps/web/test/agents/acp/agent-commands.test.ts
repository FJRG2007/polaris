import { describe, expect, it } from "vitest";
import { agentCommandList, MAX_AGENT_COMMANDS } from "@/lib/agents/acp/agent-commands";

describe("the commands an agent reports", () => {
    it("keeps readable names once, with one-line descriptions", () => {
        expect(
            agentCommandList([
                { name: "/web", description: "Search\n the web", input: { hint: "query" } },
                { name: "web", description: "again" },
                { name: "mcp:server:ask" },
                { name: "two words", description: "no" },
                { name: "", description: "no" },
                null
            ])
        ).toEqual([
            { name: "web", description: "Search the web" },
            { name: "mcp:server:ask", description: "" }
        ]);
    });

    it("is empty for what is not a list and bounded for a long one", () => {
        expect(agentCommandList({ name: "web" })).toEqual([]);
        const many = Array.from({ length: 500 }, (_, at) => ({ name: `c${at}` }));
        expect(agentCommandList(many)).toHaveLength(MAX_AGENT_COMMANDS);
    });
});

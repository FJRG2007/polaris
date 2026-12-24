/**
 * Rules in a session: what a call is refused for, that a failure refuses, and
 * that the hook script denies when Polaris does not answer.
 */

import { rulesSchema } from "@polaris/core";
import { describe, expect, it, vi } from "vitest";
import { hookScript } from "@/lib/agents/session-hooks";
import { brokenBy, guardToolCall } from "@/lib/rules/session";

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findUnique: async () => {
                throw new Error("database down");
            }
        }
    }
}));

const rules = rulesSchema.parse([
    { id: "c", name: "No force", message: "m", action: "block", kind: "command", pattern: "push\\s+(-f|--force)" },
    { id: "p", name: "No env", message: "m", action: "block", kind: "path", paths: ["*.env", "infra/**"] },
    { id: "t", name: "No web", message: "m", action: "block", kind: "tool", names: ["Web*"] }
]);

const broken = (tool: string, input: Record<string, unknown>) => brokenBy(rules, tool, input)?.id ?? null;

describe("a session's rules", () => {
    it("refuses the command, the tool and the write", () => {
        expect(broken("Bash", { command: "git push --force origin x" })).toBe("c");
        expect(broken("WebFetch", {})).toBe("t");
        expect(broken("Write", { file_path: "/work/repo/infra/a.tf" })).toBe("p");
        expect(broken("Edit", { file_path: "/work/repo/src/../prod.env" })).toBe("p");
        expect(broken("Write", {})).toBe("p");
    });

    it("lets the rest through", () => {
        expect(broken("Bash", { command: "git push origin x" })).toBeNull();
        expect(broken("Read", { file_path: "/work/repo/prod.env" })).toBeNull();
        expect(broken("Write", { file_path: "/work/repo/src/a.ts" })).toBeNull();
    });

    it("refuses what it cannot check", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        for (const body of ["{", '{"tool_name":"Bash"}'])
            expect(JSON.stringify(await guardToolCall("s", body))).toContain('"deny"');
    });

    it("is denied by the hook script itself when nothing answers", () => {
        const guarded = hookScript("http://in", "t", "http://ask", { guardUrl: "http://guard" });
        expect(guarded).toContain('if [ "$verdict" != "{}" ]; then');
        expect(guarded).toContain('"permissionDecision":"deny"');
        expect(hookScript("http://in", "t", "http://ask")).not.toContain("verdict");
    });
});

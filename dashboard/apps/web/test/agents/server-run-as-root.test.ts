/**
 * A review run on this server starts as root, and Claude Code refuses its
 * skip-permissions flag as root unless told it is in a sandbox. Every server
 * review used to stop in its first second (docs/bugs BUG-0503).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/domain-service", () => ({ appBaseUrl: vi.fn() }));
vi.mock("@/lib/deploy/ports-hostd", () => ({ HostdPorts: vi.fn() }));
vi.mock("@/lib/agents/agent-run-service", () => ({ markRunStarted: vi.fn() }));
vi.mock("@/lib/github-service", () => ({
    cloneAuthHeader: vi.fn(),
    githubAppInstallationToken: vi.fn()
}));

const executor = await import("@/lib/agents/agent-server-executor");

describe("a run's container", () => {
    it("tells the agent it is in a sandbox", () => {
        expect(executor.SANDBOX_ENV).toEqual({ IS_SANDBOX: "1" });
    });

    it("hands that to the container it starts", () => {
        const source = readFileSync(
            join(__dirname, "../../src/lib/agents/agent-server-executor.ts"),
            "utf8"
        );
        const env = source.slice(source.indexOf("env: {"), source.indexOf("ports: []"));
        expect(env).toContain("...SANDBOX_ENV");
    });
});

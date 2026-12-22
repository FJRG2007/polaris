import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/domain-service", () => ({ appBaseUrl: vi.fn() }));
vi.mock("@/lib/deploy/ports-hostd", () => ({ HostdPorts: vi.fn() }));
vi.mock("@/lib/agents/agent-run-service", () => ({ markRunStarted: vi.fn() }));
vi.mock("@/lib/github-service", () => ({
    cloneAuthHeader: vi.fn(),
    githubAppInstallationToken: vi.fn()
}));

const executor = await import("@/lib/agents/agent-server-executor");

// A pull request's body is several lines; the host daemon refuses an environment
// value with a line break in it, so a review never started.
const PROMPT = "Pull request #1794 opened.\n\n## Summary\n- one\n- two \"quoted\" $HOME `tick`";

describe("a server run's prompt", () => {
    it("reaches the environment with no control character in it", () => {
        expect(executor.encodePrompt(PROMPT)).not.toMatch(/[\u0000-\u001f\u007f]/);
    });

    it("is decoded by the boot script back to the very same text", () => {
        const decode = executor.BOOT.split("; ").slice(0, 4).join("; ");
        const out = execFileSync("sh", ["-c", `${decode}; printf %s "$INPUT_PROMPT"`], {
            env: { PATH: process.env.PATH, INPUT_PROMPT_B64: executor.encodePrompt(PROMPT) },
            windowsHide: true
        }).toString("utf8");
        expect(out).toBe(PROMPT);
    });

    it("keeps the boot script on one line", () => {
        expect(executor.BOOT).not.toContain("\n");
    });
});

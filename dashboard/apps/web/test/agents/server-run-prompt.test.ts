import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/domain-service", () => ({ appBaseUrl: vi.fn() }));
vi.mock("@/lib/deploy/ports-hostd", () => ({ HostdPorts: vi.fn() }));
vi.mock("@/lib/agents/agent-run-service", () => ({ markRunStarted: vi.fn() }));
vi.mock("@/lib/github-service", () => ({
    cloneAuthHeader: vi.fn(),
    githubAppInstallationToken: vi.fn(),
    githubLinkCallbackUrl: vi.fn()
}));

const executor = await import("@/lib/agents/agent-server-executor");

// A pull request's body is several lines; the host daemon refuses an environment
// value with a line break in it, so a review never started.
const PROMPT = 'Pull request #1794 opened.\n\n## Summary\n- one\n- two "quoted" $HOME `tick`';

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

describe("a server run's log", () => {
    // Shaped like the real lines, with made-up values.
    const LOG = [
        "Cloning into '/workspace'...",
        "::add-mask::ghs_FixtureInstallationToken0000",
        "::add-mask::FixtureRunToken",
        "\u00bb running Polaris v0.1.0...",
        "GET /repos/acme/widgets - 401",
        "::error::run failed: Bad credentials - https://docs.github.com/rest",
        "npm notice a later line"
    ]
        .map((line) => `2026-01-02T03:04:05.000000000Z ${line}`)
        .join("\n");

    it("never shows what the runtime asked to mask, nor a GitHub token", () => {
        const shown = executor.redactRunLog(`${LOG}\ntoken ghp_FixturePersonalToken1234`);
        expect(shown).not.toContain("FixtureInstallationToken");
        expect(shown).not.toContain("FixtureRunToken");
        expect(shown).not.toContain("ghp_Fixture");
        expect(shown).toContain("running Polaris");
    });

    it("names the last error a run printed before it died", () => {
        expect(executor.lastErrorOf(LOG)).toBe(
            "run failed: Bad credentials - https://docs.github.com/rest"
        );
        expect(executor.lastErrorOf("2026-01-02T03:04:05.000000000Z Killed\n")).toBe("Killed");
        expect(executor.lastErrorOf("")).toBeNull();
    });

    // A review was posted and the run still showed as failed: nothing reports a
    // server run's end but its log.
    it("knows a run that delivered its result from one that died", () => {
        const done = "2026-01-02T03:04:05.000000000Z \u00bb Task complete.";
        expect(executor.finishedCleanly(`::set-output name=result::ok\n${done}`)).toBe(true);
        expect(executor.finishedCleanly("\u001b[32m\u00bb Task complete.\u001b[0m")).toBe(true);
        expect(executor.finishedCleanly(LOG)).toBe(false);
        expect(
            executor.finishedCleanly(
                `${done}\n2026-01-02T03:04:06.000000000Z ::error::run failed: lost the result`
            )
        ).toBe(false);
        expect(executor.finishedCleanly("")).toBe(false);
    });

    async function logOf(...chunks: string[]): Promise<string> {
        const { HostdPorts } = await import("@/lib/deploy/ports-hostd");
        vi.mocked(HostdPorts).mockImplementation(function () {
            return {
                logs: async (_ref: string, onData: (chunk: Buffer) => void) =>
                    chunks.forEach((chunk) => onData(Buffer.from(chunk)))
            } as never;
        });
        return executor.serverRunLog("run-1");
    }

    it("keeps the end of a log too long to read whole", async () => {
        const noise = `${"x".repeat(150)}\n`.repeat(2000);
        const done = await logOf(noise, "\u00bb Task complete.\n");
        expect(done.length).toBeLessThanOrEqual(200_000);
        expect(executor.finishedCleanly(done)).toBe(true);
        const failed = await logOf(
            `\u00bb Task complete.\n${noise}2026-01-02T03:04:06.000000000Z ::error::run failed: lost the result\n`
        );
        expect(executor.lastErrorOf(failed)).toBe("run failed: lost the result");
    });

    it("never shows the rest of a line whose start was cut off", async () => {
        const masked = `::add-mask::${"s".repeat(150_000)}`;
        const tail = `${"y".repeat(99_999)}\n`;
        expect(await logOf(`${masked}\n`, tail)).not.toContain("s");
        expect(await logOf(`::add-mask::${"s".repeat(150_000)}`, "s".repeat(150_000))).toBe("");
    });
});

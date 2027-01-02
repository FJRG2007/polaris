/**
 * Handing a running container to another agent: refused before the terminal is
 * touched, nothing of the first agent left for the next one, and the record
 * put back whole when the change does not go through.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import * as commands from "@/lib/agents/session-commands";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { switchedNotice } from "@/lib/agents/session-handoff";

const db = vi.hoisted(() => ({ findUnique: vi.fn(), updateMany: vi.fn() }));

vi.mock("@polaris/db", () => ({
    prisma: { agentSession: db },
    Prisma: { DbNull: "DbNull" }
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const service = await import("@/lib/agents/session-service");

const target = {
    cli: "codex",
    accountId: "11111111-1111-4111-8111-111111111111",
    useMachineLogin: false,
    modelChoice: null,
    surface: "chat" as const
};

beforeEach(() => {
    db.findUnique.mockReset();
    db.updateMany.mockReset();
});

function hasSh(): boolean {
    try {
        execFileSync("sh", ["-c", "true"], { windowsHide: true, stdio: "ignore" });
        return true;
    } catch {
        return false;
    }
}

describe("the swap script", () => {
    const script = commands.swapAgentScript("/session/polaris", "/session/claim.part");

    it("refuses before it closes anything", () => {
        const closes = script.indexOf("tmux kill-server");
        expect(closes).toBeGreaterThan(0);
        for (const code of Object.values(commands.NOT_SWAPPED))
            expect(script.lastIndexOf(`exit ${code}`)).toBeLessThan(closes);
    });

    it("clears the first agent's conversation and settings, then boots again", () => {
        const closes = script.indexOf("tmux kill-server");
        const boot = script.indexOf("tmux new-session");
        for (const file of ["agent-session-id", "permission-mode", "model", "effort", "prompts"]) {
            const at = script.indexOf(`rm -rf "$d/${file}"`);
            expect(at).toBeGreaterThan(closes);
            expect(at).toBeLessThan(boot);
        }
        // It returns: the container already has the process that keeps it up.
        expect(script.trimEnd().split("\n").at(-1)).toContain("tmux new-session");
    });

    it("takes only a file name Polaris wrote", () => {
        expect(() => commands.swapAgentScript("/session/polaris", "/x; rm -rf /")).toThrow();
    });

    it("lists every name a boot was given, so the next one can take them away", () => {
        const env = commands.withEnvNames({ OPENAI_API_KEY: "k", PATH: "/bin", "not a name": "x" });
        expect(env[commands.ENV_NAMES]).toBe("OPENAI_API_KEY");
    });

    it.runIf(hasSh())("writes an environment a shell reads back exactly", () => {
        const dir = mkdtempSync(join(tmpdir(), "polaris-claim-"));
        const file = join(dir, "claim.env").replace(/\\/g, "/");
        const value = 'it\'s "$HOME" `id` \\ end';
        writeFileSync(file, commands.claimFileBody({ ODD: value }));
        const said = execFileSync("sh", ["-c", '. "$1"; printf %s "$ODD"', "sh", file], {
            windowsHide: true,
            encoding: "utf8"
        });
        expect(said).toBe(value);
    });
});

describe("changeSessionAgent", () => {
    it("changes nothing for a session that is gone", async () => {
        db.findUnique.mockResolvedValue(null);
        expect(await service.changeSessionAgent("s", target)).toBeNull();
        expect(db.updateMany).not.toHaveBeenCalled();
    });

    it("is null when somebody else changed it first, and only matches what it read", async () => {
        db.findUnique.mockResolvedValue({ cli: "claude", tokenHash: "old" });
        db.updateMany.mockResolvedValue({ count: 0 });
        expect(await service.changeSessionAgent("s", target)).toBeNull();
        const { where, data } = db.updateMany.mock.calls[0]![0];
        expect(where).toMatchObject({ id: "s", cli: "claude", tokenHash: "old" });
        expect(where.state.notIn).toEqual(expect.arrayContaining(["stopped", "failed", "queued"]));
        expect(data).toMatchObject({
            cli: "codex",
            accountId: target.accountId,
            surface: "chat",
            vendorSessionId: null,
            permissionMode: null,
            effort: null,
            limitWaitUntil: null
        });
        expect(data.tokenHash).not.toBe("old");
    });

    it("puts back everything it read, only while the change is still its own", async () => {
        db.updateMany.mockResolvedValue({ count: 1 });
        const before = {
            cli: "claude",
            tokenHash: "old",
            vendorSessionId: "v",
            todos: null,
            contextUsage: { used: 1 }
        };
        await service.restoreSessionAgent("s", "token", before as never);
        const { where, data } = db.updateMany.mock.calls[0]![0];
        expect(where.tokenHash).toBeTruthy();
        expect(where.tokenHash).not.toBe("token");
        expect(data).toEqual({ ...before, todos: "DbNull", liveState: "DbNull" });
    });
});

describe("where the session answers after a switch", async () => {
    const { surfaceAfterSwitch } = await import("@/lib/agents/session-runtime");
    const at = (cli: string, surface: "chat" | "terminal") =>
        ({ cli, surface, place: "local" }) as const;

    it("stays in Chat between two agents that can be there", () => {
        expect(surfaceAfterSwitch(at("claude", "chat"), "codex")).toBe("chat");
    });

    it("goes to the terminal for an agent with no Chat", () => {
        expect(surfaceAfterSwitch(at("claude", "chat"), "aider")).toBe("terminal");
    });

    it("keeps the terminal somebody chose, and nobody else's", () => {
        expect(surfaceAfterSwitch(at("claude", "terminal"), "codex")).toBe("terminal");
        expect(surfaceAfterSwitch(at("polaris-native", "terminal"), "claude")).toBe("chat");
        expect(surfaceAfterSwitch(at("polaris-native", "terminal"), "opencode")).toBe("chat");
    });
});

describe("the line in the thread", () => {
    it("is said in the reader's words", async () => {
        const { knownAgentText } = await import("@/lib/agents/words");
        const t = ((key: string, values: unknown) => JSON.stringify([key, values])) as never;
        expect(knownAgentText(t, switchedNotice("Claude Code", "Codex"))).toBe(
            JSON.stringify(["text.switchedAgent", { from: "Claude Code", to: "Codex" }])
        );
    });
});

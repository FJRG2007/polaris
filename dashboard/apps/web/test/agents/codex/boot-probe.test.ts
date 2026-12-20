// @vitest-environment node
/**
 * A Codex session on a ChatGPT plan reaching its first answer: the machine
 * probe the driver opens with is the real shell line the daemon would exec
 * (root, the container's own environment, `codex` only in the agent's npm
 * prefix), and the app-server behind it is the fake one. Only the container
 * itself is replaced, by a temporary folder; no Docker runs here.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StdioPipe } from "./stdio-pipe";
import { helpProbe, isNotInstalled, hasAppServer } from "@/lib/agents/codex/protocol";
import { CodexNotInstalled, CodexSessionDriver, type CodexDriverDeps } from "@/lib/agents/codex/session-driver";

vi.mock("@polaris/db", () => ({ prisma: {}, Prisma: {} }));

const { withAgentPath } = await import("@/lib/agents/session-commands");
const { shellQuote } = await import("@/lib/agents/session-hooks");

const roots: string[] = [];
const pipes: StdioPipe[] = [];
afterEach(() => {
    for (const pipe of pipes.splice(0)) pipe.stop();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A machine: an agent home, with or without Codex in its npm prefix. */
function machine(withCodex: boolean): string {
    const home = mkdtempSync(join(tmpdir(), "polaris-codex-"));
    roots.push(home);
    if (withCodex) {
        const bin = join(home, ".npm-global", "bin");
        mkdirSync(bin, { recursive: true });
        const file = join(bin, "codex");
        writeFileSync(
            file,
            '#!/bin/sh\nif [ "$1" = app-server ] && [ "$2" = --help ]; then\n  echo "Usage: codex app-server [OPTIONS] [COMMAND]"\n  exit 0\nfi\nexit 1\n'
        );
        chmodSync(file, 0o755);
    }
    // A drive letter's colon would split a PATH entry, so a Windows checkout of
    // this test hands the shell the form it reads (`/c/Users/...`).
    return home.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_all, drive: string) => `/${drive.toLowerCase()}`);
}

/** The daemon's exec: a shell with the container's environment, no agent PATH. */
function exec(home: string, script: string): { code: number; output: string } {
    const env = { ...process.env, POLARIS_HOME: home };
    const result = spawnSync("sh", ["-c", script], { env, encoding: "utf8" });
    return { code: result.status ?? 1, output: `${result.stdout}${result.stderr}` };
}

describe("the Codex probe on the machine", () => {
    it("finds a Codex installed in the agent's npm prefix, which the exec PATH does not hold", () => {
        const home = machine(true);
        const bare = exec(home, helpProbe(shellQuote));
        expect(isNotInstalled(bare.output)).toBe(true);
        const found = exec(home, withAgentPath(helpProbe(shellQuote)));
        expect(isNotInstalled(found.output)).toBe(false);
        expect(hasAppServer(found.output)).toBe(true);
    });

    it("says plainly when there is no Codex at all", () => {
        const probed = exec(machine(false), withAgentPath(helpProbe(shellQuote)));
        expect(isNotInstalled(probed.output)).toBe(true);
        expect(hasAppServer(probed.output)).toBe(false);
    });
});

function driverOn(home: string) {
    const pipe = new StdioPipe();
    pipes.push(pipe);
    const events: { kind: string; detail: string; subject: string }[] = [];
    const deps: CodexDriverDeps = {
        session: async () => ({ workdir: "/work", vendorSessionId: null, mode: "full" }),
        help: async () => exec(home, withAgentPath(helpProbe(shellQuote))).output,
        start: async () => undefined,
        pipe: async () => pipe,
        storeRows: async () => undefined,
        recordEvents: async (_id, recorded) => {
            events.push(...recorded);
        },
        recordVendorId: async () => undefined,
        ask: async () => "allow",
        turnEnded: async () => undefined,
        touch: () => undefined,
        drafts: () => ({ set: () => undefined, end: () => undefined }),
        log: () => undefined,
        pipeOptions: { minPollMs: 5, maxPollMs: 20 },
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 10)))
    };
    return { driver: new CodexSessionDriver("session-1", deps), pipe };
}

describe("a Codex session signed in with the ChatGPT plan", () => {
    it("opens its app-server and sends the first prompt when Codex is installed", async () => {
        const { driver, pipe } = driverOn(machine(true));
        await driver.prompt("hello");
        const deadline = Date.now() + 8_000;
        while (driver.busy && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
        await driver.settled();
        const methods = pipe.received().map((frame) => frame.method ?? null);
        expect(methods).toContain("initialize");
        expect(methods).toContain("turn/start");
        driver.close();
    });

    it("refuses with a sentence, not a terminal fallback, when Codex never installed", async () => {
        const { driver } = driverOn(machine(false));
        await expect(driver.prompt("hello")).rejects.toBeInstanceOf(CodexNotInstalled);
    });
});

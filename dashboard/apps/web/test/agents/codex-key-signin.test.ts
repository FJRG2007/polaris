/**
 * Codex's interface does not read OPENAI_API_KEY from the environment: with no
 * stored login it waits on its own browser sign-in, which is how a session
 * given only an OpenAI key sat on "Starting". The boot stores the key with
 * `codex login --with-api-key` (key on stdin) before the agent starts, never
 * over a login already there, and does nothing for any other tool.
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as commands from "@/lib/agents/session-commands";

const script = ["as_agent() { sh -c \"$1\"; }", ...commands.SIGNIN_CODEX_KEY].join("\n");

function boot(env: Record<string, string>, existingLogin = false) {
    const root = mkdtempSync(join(tmpdir(), "polaris-codex-"));
    const bin = join(root, "bin");
    const home = join(root, "home");
    mkdirSync(bin);
    mkdirSync(join(home, ".codex"), { recursive: true });
    if (existingLogin) writeFileSync(join(home, ".codex", "auth.json"), '{"tokens":{}}');
    // A stand-in `codex`: `login --with-api-key` stores what it reads on stdin.
    writeFileSync(
        join(bin, "codex"),
        ['#!/bin/sh', '[ "$1 $2" = "login --with-api-key" ] || exit 2', `cat > "${join(home, ".codex", "key-seen")}"`, `echo '{"OPENAI_API_KEY":"x"}' > "${join(home, ".codex", "auth.json")}"`].join("\n")
    );
    chmodSync(join(bin, "codex"), 0o755);
    const result = spawnSync("/bin/sh", ["-c", script], {
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, POLARIS_AS_ROOT: "", ...env }
    });
    return { result, seen: join(home, ".codex", "key-seen") };
}

describe.runIf(process.platform !== "win32")("the boot's Codex sign-in with an API key", () => {
    it("stores the key through stdin before Codex starts", () => {
        const { result, seen } = boot({ POLARIS_AGENT_BINARY: "codex", OPENAI_API_KEY: "sk-fixture-key" });
        expect(result.status).toBe(0);
        expect(readFileSync(seen, "utf8")).toBe("sk-fixture-key");
        expect(result.stdout).toContain("Codex is signed in with the OpenAI API key");
    });

    it("leaves a login that is already there alone", () => {
        const { seen } = boot({ POLARIS_AGENT_BINARY: "codex", OPENAI_API_KEY: "sk-fixture-key" }, true);
        expect(existsSync(seen)).toBe(false);
    });

    it("does nothing for another tool or without a key", () => {
        expect(existsSync(boot({ POLARIS_AGENT_BINARY: "claude", OPENAI_API_KEY: "sk-fixture-key" }).seen)).toBe(false);
        expect(existsSync(boot({ POLARIS_AGENT_BINARY: "codex" }).seen)).toBe(false);
    });
});

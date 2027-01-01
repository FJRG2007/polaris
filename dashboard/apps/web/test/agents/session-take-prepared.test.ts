/**
 * The session's side of a spare's preparation, run by a real shell: it waits
 * only for work that is its own and still under way, so a preparation for
 * another agent, or one that died, never holds a start.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import * as commands from "@/lib/agents/session-commands";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";

const HAS_PROC =
    spawnSync("sh", ["-c", 'grep -q "^State:" /proc/$$/status'], { windowsHide: true }).status ===
    0;

/** Takes over a preparation for `octo/repo` and `agent`, whose process runs
 *  `work`, as a session that wants `codex`. */
function take(agent: string, work: string, cloned: boolean) {
    const dir = mkdtempSync(join(tmpdir(), "polaris-prepared-")).replace(/\\/g, "/");
    mkdirSync(`${dir}/prepared`);
    mkdirSync(`${dir}/repo`);
    writeFileSync(`${dir}/prepared/log`, "");
    writeFileSync(`${dir}/prepared/key`, `octo/repo main\n${agent}`);
    if (cloned) writeFileSync(`${dir}/prepared/cloned`, "ok\n");
    const moved = (lines: readonly string[]) =>
        lines.join("\n").replaceAll("/session/prepared", `${dir}/prepared`);
    const script = [
        "set -e",
        `( ${work} ) >/dev/null 2>&1 &`,
        "worker=$!",
        `echo "$worker" > "${dir}/prepared/pid"`,
        moved(commands.TAKE_PREPARED),
        'echo "early=$polaris_early"',
        moved(commands.AWAIT_PREPARED_AGENT),
        'if grep -qs "^State:[[:space:]]*[^ZX[:space:]]" "/proc/$worker/status"; then echo worker=running; kill "$worker"; else echo worker=gone; fi'
    ].join("\n");
    const done = spawnSync("sh", ["-c", script.replaceAll("$DIR", dir)], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 25_000,
        env: {
            ...process.env,
            GITHUB_REPOSITORY: "octo/repo",
            POLARIS_BASE_REF: "main",
            POLARIS_AGENT_BINARY: "codex",
            POLARIS_WORKDIR: `${dir}/repo`
        }
    });
    return { dir, done };
}

describe.runIf(HAS_PROC)("taking over a preparation", () => {
    it("waits for its own agent's install", () => {
        const { dir, done } = take(
            "codex",
            'sleep 1; : > "$DIR/prepared/installed"; : > "$DIR/installed"',
            true
        );
        expect(done.status, done.stderr).toBe(0);
        expect(done.stdout).toContain("early=yes");
        expect(existsSync(`${dir}/installed`)).toBe(true);
        expect(existsSync(`${dir}/prepared`)).toBe(false);
    }, 30_000);

    it("keeps the checkout and ends the install of another agent", () => {
        const { dir, done } = take("claude", "sleep 20", true);
        expect(done.status, done.stderr).toBe(0);
        expect(done.stdout).toContain("early=yes");
        expect(done.stdout).toContain("worker=gone");
        expect(existsSync(`${dir}/repo`)).toBe(true);
        expect(existsSync(`${dir}/prepared`)).toBe(false);
    }, 30_000);

    it("does not wait for one whose process died, and clears its half clone", () => {
        const { dir, done } = take("codex", "exit 1", false);
        expect(done.status, done.stderr).toBe(0);
        expect(done.stdout).toContain("early=no");
        expect(existsSync(`${dir}/repo`)).toBe(false);
        expect(existsSync(`${dir}/prepared`)).toBe(false);
    }, 30_000);
});

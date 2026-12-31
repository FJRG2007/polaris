import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { hookScript } from "@/lib/agents/session-hooks";

const made: string[] = [];
const folder = () => {
    const at = fs.mkdtempSync(path.join(os.tmpdir(), "status-line-"));
    made.push(at);
    return at;
};
const settings = (at: string, name: string, command: string) => {
    fs.mkdirSync(path.join(at, ".claude"), { recursive: true });
    fs.writeFileSync(
        path.join(at, ".claude", name),
        JSON.stringify({ statusLine: { type: "command", command } })
    );
};
const shown = (repo: string, home: string) =>
    spawnSync("sh", ["-c", hookScript("http://127.0.0.1:1/ingest", "token")], {
        cwd: repo,
        input: JSON.stringify({ model: { display_name: "Example" } }),
        encoding: "utf8",
        env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: "", POLARIS_HOOK_EVENT: "StatusLine" }
    }).stdout;

afterEach(() => {
    for (const at of made.splice(0)) fs.rmSync(at, { recursive: true, force: true });
});

describe("the status line under Polaris's", () => {
    it("shows nothing when nobody set one", () => {
        expect(shown(folder(), folder())).toBe("");
    });

    it("shows the person's own, given Claude Code's payload", () => {
        const home = folder();
        settings(home, "settings.json", "grep -o Example");
        expect(shown(folder(), home).trim()).toBe("Example");
    });

    it("ranks the checkout's over the person's, as Claude Code does", () => {
        const [repo, home] = [folder(), folder()];
        settings(home, "settings.json", "echo person");
        settings(repo, "settings.json", "echo repository");
        expect(shown(repo, home).trim()).toBe("repository");
        settings(repo, "settings.local.json", "echo local");
        expect(shown(repo, home).trim()).toBe("local");
    });
});

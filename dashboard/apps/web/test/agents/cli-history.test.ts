import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, describe, expect, it } from "vitest";
import * as history from "@/lib/agents/cli-history";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";

const home = mkdtempSync(join(tmpdir(), "cli-history-"));
const at = home.replace(/\\/g, "/");
afterAll(() => rmSync(home, { recursive: true, force: true }));

const ID = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";

function keep(id: string, ask: string, seconds: number) {
    const folder = join(home, "claude", "projects", "-session-repo");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `${id}.jsonl`);
    const line = JSON.stringify({
        type: "user",
        cwd: "/session/repo",
        message: { role: "user", content: ask }
    });
    writeFileSync(file, `${line}\n`);
    utimesSync(file, seconds, seconds);
}

const sh = (script: string) =>
    execFileSync("sh", ["-s"], {
        input: script,
        env: { ...process.env, CLAUDE_CONFIG_DIR: `${at}/claude` }
    }).toString("utf8");

describe("a CLI's kept conversations", () => {
    keep(ID, 'Fix the "login" page', 1_000_000);
    keep(OTHER, "Write the notes", 2_000_000);

    it("lists the newest first with what was asked and where", () => {
        const { rows, more } = history.parseList("claude", sh(history.listScript("claude", 0, "")));
        expect(more).toBe(false);
        expect(rows.map((row) => row.id)).toEqual([OTHER, ID]);
        expect(rows[1]).toMatchObject({ title: 'Fix the "login" page', folder: "/session/repo" });
    });

    it("narrows by words, taken literally", () => {
        const found = history.parseList("claude", sh(history.listScript("claude", 0, "NOTES")));
        expect(found.rows.map((row) => row.id)).toEqual([OTHER]);
        const none = history.parseList("claude", sh(history.listScript("claude", 0, "$(echo Write)")));
        expect(none.rows).toEqual([]);
    });

    it("finds one by its id and nothing for another", () => {
        const file = history.parseFound(sh(history.findScript("claude", ID)));
        expect(file?.path.endsWith(`${ID}.jsonl`)).toBe(true);
        expect(file?.folder).toBe("/session/repo");
        expect(history.parseFound(sh(history.findScript("claude", "missing")))).toBeNull();
        expect(() => history.findScript("claude", "../x")).toThrow();
    });

    it("reads the words of a line that was cut", () => {
        expect(history.askedText('"message":{"role":"user","content":"Half a sent\\u00')).toBe("Half a sent");
    });

    it("quotes the folder in the command to paste", () => {
        expect(history.terminalResume("claude", ID, "/a b")).toBe(`cd '/a b' && claude --resume ${ID}`);
        expect(history.terminalResume("codex", ID, "")).toBe(`codex resume ${ID}`);
    });
});

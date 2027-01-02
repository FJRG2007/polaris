import { join } from "node:path";
import { tmpdir } from "node:os";
import { knownAgentText } from "@/lib/agents/words";
import { execFileSync, spawnSync } from "node:child_process";
import { ROOT_ASKS_NOTE } from "@/lib/agents/session-quirks";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SESSION_ANSWERS_PROGRAM } from "@/lib/agents/session-answers";
import { modePresses, STORED_NEWER_PROGRAM } from "@/lib/agents/session-commands";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";

let home = "";

beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "polaris-answers-"));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

function answer(env: Record<string, string>): void {
    execFileSync(process.execPath, ["-e", SESSION_ANSWERS_PROGRAM], {
        env: { PATH: process.env.PATH ?? "", HOME: home, ...env }
    });
}

const read = (rel: string): string => readFileSync(join(home, rel), "utf8");

function put(rel: string, text: string): void {
    mkdirSync(join(home, rel, ".."), { recursive: true });
    writeFileSync(join(home, rel), text);
}

describe("a session's own first-run answers", () => {
    it("approves the API key Claude Code would ask about, even one refused before", () => {
        const key = `sk-ant-fixture-${"x".repeat(12)}0123456789abcdefghij`;
        put(".claude.json", JSON.stringify({ theme: "x", customApiKeyResponses: { rejected: [key.slice(-20)] } }));
        answer({ POLARIS_AGENT_BINARY: "claude", ANTHROPIC_API_KEY: key });
        for (const rel of [".claude.json", ".claude/.claude.json"]) {
            const saved = JSON.parse(read(rel));
            expect(saved.customApiKeyResponses.approved).toEqual([key.slice(-20)]);
            expect(saved.customApiKeyResponses.rejected).toEqual([]);
        }
        expect(JSON.parse(read(".claude.json")).theme).toBe("x");
    });

    it("picks Gemini's sign-in method only where none is chosen", () => {
        answer({ POLARIS_AGENT_BINARY: "gemini", GEMINI_API_KEY: "fixture" });
        expect(JSON.parse(read(".gemini/settings.json")).security.auth.selectedType).toBe("gemini-api-key");
        put(".gemini/settings.json", JSON.stringify({ security: { auth: { selectedType: "vertex-ai" } } }));
        answer({ POLARIS_AGENT_BINARY: "gemini", GEMINI_API_KEY: "fixture" });
        expect(JSON.parse(read(".gemini/settings.json")).security.auth.selectedType).toBe("vertex-ai");
    });

    it("trusts the folder for Copilot and keeps its comments and sign-in", () => {
        put(".copilot/config.json", '// managed\n{ "token": "fixture" }\n');
        answer({ POLARIS_AGENT_BINARY: "copilot", POLARIS_WORKDIR: "/work/a" });
        const text = read(".copilot/config.json");
        expect(text.startsWith("// managed\n")).toBe(true);
        expect(JSON.parse(text.slice("// managed\n".length))).toEqual({ token: "fixture", trustedFolders: ["/work/a"] });
    });

    it("leaves a file it cannot read as it is", () => {
        put(".copilot/config.json", "{ not json");
        answer({ POLARIS_AGENT_BINARY: "copilot", POLARIS_WORKDIR: "/work/a" });
        expect(read(".copilot/config.json")).toBe("{ not json");
    });

    it("trusts the folder for Codex once, after what is there", () => {
        put(".codex/config.toml", 'model = "x"');
        const env = { POLARIS_AGENT_BINARY: "codex", POLARIS_WORKDIR: "/work/a" };
        answer(env);
        answer(env);
        expect(read(".codex/config.toml")).toBe('model = "x"\n\n[projects."/work/a"]\ntrust_level = "trusted"\n');
    });
});

describe("a stored sign-in against the copy in the home", () => {
    const file = (when: string | null) => JSON.stringify(when ? { last_refresh: when } : {});
    const newer = (stored: string | null, kept: string | null): boolean => {
        put("auth.json", file(kept));
        const run = spawnSync(process.execPath, ["-e", STORED_NEWER_PROGRAM, "STORED", join(home, "auth.json")], {
            windowsHide: true,
            env: { PATH: process.env.PATH ?? "", STORED: Buffer.from(file(stored)).toString("base64") }
        });
        return run.status === 0;
    };

    it("replaces the copy only when both say when and the stored one is later", () => {
        expect(newer("2027-01-02T00:00:00Z", "2027-01-01T00:00:00Z")).toBe(true);
        expect(newer("2027-01-01T00:00:00Z", "2027-01-02T00:00:00Z")).toBe(false);
        expect(newer("2027-01-02T00:00:00Z", null)).toBe(false);
        expect(newer(null, "2027-01-01T00:00:00Z")).toBe(false);
    });
});

describe("Claude Code on a server signed in as root", () => {
    it("counts presses over a cycle with no bypass in it", () => {
        expect(modePresses("plan", "ask", false)).toBe(1);
        expect(modePresses("auto", "ask", false)).toBe(1);
        expect(modePresses("plan", "ask")).toBe(2);
    });

    it("says so on the session in the reader's words", () => {
        expect(knownAgentText(((key: string) => key) as never, ROOT_ASKS_NOTE)).toBe("text.rootAsks");
    });
});

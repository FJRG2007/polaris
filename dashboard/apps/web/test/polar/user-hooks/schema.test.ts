import { describe, expect, it } from "vitest";
import * as schema from "@/lib/polar/user-hooks/schema";

describe("matcherMatches (Claude Code's matcher rules)", () => {
    it("matches everything when absent, empty or *", () => {
        for (const matcher of [undefined, "", "*"]) expect(schema.matcherMatches(matcher, "Bash")).toBe(true);
    });

    it("reads a plain word or a | or , list as exact names", () => {
        expect(schema.matcherMatches("Edit|Write", "Write")).toBe(true);
        expect(schema.matcherMatches("Edit, Write", "Edit")).toBe(true);
        expect(schema.matcherMatches("Edit", "NotebookEdit")).toBe(false);
        expect(schema.matcherMatches("bash", "Bash")).toBe(false);
    });

    it("reads anything else as an unanchored regular expression", () => {
        expect(schema.matcherMatches("Edit.*", "NotebookEdit")).toBe(true);
        expect(schema.matcherMatches("^Edit.*", "NotebookEdit")).toBe(false);
        expect(schema.matcherMatches(".*Edit", "NotebookEdit")).toBe(true);
        expect(schema.matcherMatches("^Edit$", "Edit")).toBe(true);
        expect(schema.matcherMatches("mcp__memory__.*", "mcp__memory__store")).toBe(true);
    });

    it("never matches with a pattern that does not compile, and names the problem", () => {
        expect(schema.matcherMatches("(", "(")).toBe(false);
        expect(schema.matcherProblem("(")).not.toBeNull();
        expect(schema.matcherProblem("Edit|Write")).toBeNull();
    });
});

describe("readHooksConfig", () => {
    it("keeps what reads and names each part that does not", () => {
        const read = schema.readHooksConfig({
            PreToolUse: [
                { matcher: "Bash", hooks: [{ type: "command", command: "./check.sh", timeout: 5 }] },
                { matcher: "(", hooks: [{ type: "command", command: "x" }] },
                { hooks: [{ type: "mcp_tool", server: "s", tool: "t" }, { type: "http", url: "ftp://nope" }] }
            ],
            Setup: [{ hooks: [{ type: "command", command: "x" }] }],
            SessionStart: [{ hooks: [{ type: "prompt", prompt: "Is it ok?" }] }],
            Stop: "not a list"
        });
        expect(read.config.PreToolUse).toEqual([
            { matcher: "Bash", hooks: [{ type: "command", command: "./check.sh", timeout: 5 }] }
        ]);
        expect(read.issues).toEqual([
            { path: "PreToolUse[1].matcher", problem: "bad_matcher" },
            { path: "PreToolUse[2].hooks[0]", problem: "unsupported_type" },
            { path: "PreToolUse[2].hooks[1]", problem: "invalid_handler" },
            { path: "Setup", problem: "unknown_event" },
            { path: "SessionStart[0].hooks[0]", problem: "prompt_not_here" },
            { path: "Stop", problem: "not_a_list" }
        ]);
    });

    it("refuses a timeout past the ceiling and a control character in a command", () => {
        const read = schema.readHooksConfig({
            PostToolUse: [{ hooks: [{ type: "command", command: "a", timeout: 601 }, { type: "command", command: "a\u0007b" }] }]
        });
        expect(read.config).toEqual({});
        expect(read.issues.map((issue) => issue.problem)).toEqual(["invalid_handler", "invalid_handler"]);
    });

    it("takes the exec form with args", () => {
        const read = schema.readHooksConfig({
            PreToolUse: [{ hooks: [{ type: "command", command: "node", args: ["check.js", "--fix"] }] }]
        });
        expect(read.issues).toEqual([]);
        expect(schema.handlerCount(read.config)).toBe(1);
    });
});

describe("parseHooksText", () => {
    it("takes an empty text as no hooks, and a pasted settings file's hooks block", () => {
        expect(schema.parseHooksText("  ")).toEqual({ hooks: {} });
        const settings = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo" }] }] }, model: "x" });
        expect(schema.parseHooksText(settings)).toEqual({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo" }] }] } });
    });

    it("refuses JSON that does not parse, a size past the ceiling, and any issue", () => {
        expect(schema.parseHooksText("{ nope")).toEqual({ problem: "invalid_json" });
        expect(schema.parseHooksText(`"${"x".repeat(schema.CONFIG_BYTES_MOST)}"`)).toEqual({ problem: "too_large" });
        expect(schema.parseHooksText('{"Nope": []}')).toEqual({
            problem: "issues",
            issues: [{ path: "Nope", problem: "unknown_event" }]
        });
    });

    it("reads a settings file's hooks, and none when it turns them all off", () => {
        expect(schema.hooksOfSettingsFile('{"hooks": {"Stop": []}}')).toEqual({ Stop: [] });
        expect(schema.hooksOfSettingsFile('{"hooks": {"Stop": []}, "disableAllHooks": true}')).toBeNull();
        expect(schema.hooksOfSettingsFile("not json")).toBeNull();
    });
});

/**
 * Code's "/" commands: which are on offer where, how a typed one is read, and
 * how a handed-over one is spelled for each CLI.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as codeCommands from "@/lib/polar/code-commands";
import { codeSlashMatches } from "@/components/polar/polar-code-slash";
import { automaticChoice, type PolarCommandRow } from "@/lib/polar/shared";
import * as enigmaSlash from "@/lib/polar/enigma-slash";

describe("the commands on offer", () => {
    it("starts a task with its own commands only", () => {
        expect(codeCommands.codeCommandsFor("start", null)).toEqual(["help", "resume", "model", "clear", "goal", "config", "hooks"]);
    });

    it("gives a Claude Code session every handed-over command", () => {
        expect(codeCommands.codeCommandsFor("thread", "claude")).toEqual([
            "help",
            "new",
            "resume",
            "clear",
            "compact",
            "review",
            "security-review",
            "init",
            "stop",
            "rename",
            "diff",
            "context",
            "export",
            "memory",
            "goal",
            "plan",
            "simplify",
            "copy",
            "btw",
            "config",
            "hooks",
            "effort",
            "agents",
            "add-dir",
            "doctor",
            "exit"
        ]);
    });

    it("gives another CLI only what it has, and an unknown one only Polaris's own", () => {
        const codex = codeCommands.codeCommandsFor("thread", "codex");
        expect(codex).toContain("compact");
        expect(codex).toContain("clear");
        expect(codex).not.toContain("review");
        expect(codex).not.toContain("security-review");
        expect(codeCommands.codeCommandsFor("thread", "aider")).toEqual([
            "help",
            "new",
            "resume",
            "stop",
            "rename",
            "diff",
            "context",
            "export",
            "memory",
            "goal",
            "copy",
            "btw",
            "config",
            "hooks",
            "exit"
        ]);
        expect(codeCommands.codeCommandsFor("thread", null)).not.toContain("compact");
    });
});

describe("a command typed whole", () => {
    const claude = codeCommands.codeCommandsFor("thread", "claude");

    it("reads the name and what follows it", () => {
        expect(codeCommands.codeCommandIn("/compact keep the API notes", claude)).toEqual({
            command: "compact",
            rest: "keep the API notes"
        });
        expect(codeCommands.codeCommandIn("  /STOP  ", claude)).toEqual({ command: "stop", rest: "" });
        expect(codeCommands.codeCommandIn("/security-review", claude)).toEqual({
            command: "security-review",
            rest: ""
        });
    });

    it("leaves anything else as a message", () => {
        expect(codeCommands.codeCommandIn("please /compact", claude)).toBeNull();
        expect(codeCommands.codeCommandIn("/compactor", claude)).toBeNull();
        expect(codeCommands.codeCommandIn("/model", claude)).toBeNull();
        expect(codeCommands.codeCommandIn("", claude)).toBeNull();
    });
});

describe("a handed-over command", () => {
    it("is spelled the way each CLI spells it", () => {
        expect(codeCommands.forwardedText("clear", "", "claude")).toBe("/clear");
        expect(codeCommands.forwardedText("clear", "", "codex")).toBe("/new");
        expect(codeCommands.forwardedText("clear", "", "opencode")).toBe("/new");
        expect(codeCommands.forwardedText("compact", "", "gemini")).toBe("/compress");
        expect(codeCommands.forwardedText("init", "", "codex")).toBe("/init");
    });

    it("keeps the words after it only where the CLI takes them", () => {
        expect(codeCommands.forwardedText("compact", "keep the plan", "claude")).toBe(
            "/compact keep the plan"
        );
        expect(codeCommands.forwardedText("review", "123", "claude")).toBe("/review 123");
        expect(codeCommands.forwardedText("compact", "keep the plan", "codex")).toBe("/compact");
        expect(codeCommands.forwardedText("init", "extra", "claude")).toBe("/init");
    });

    it("is nothing for Polaris's own commands or a CLI without it", () => {
        expect(codeCommands.forwardedText("stop", "", "claude")).toBeNull();
        expect(codeCommands.forwardedText("review", "", "codex")).toBeNull();
    });
});

describe("the list", () => {
    const own: PolarCommandRow[] = [
        { id: "1", shortcut: "review", prompt: "Mine", choice: automaticChoice() },
        { id: "2", shortcut: "standup", prompt: "Write the standup", choice: automaticChoice() }
    ];
    const commands = codeCommands.codeCommandsFor("thread", "claude");

    it("puts Code's commands first and hides a person's own of the same name", () => {
        const found = codeSlashMatches("/", [], own, commands);
        expect(found.slice(0, commands.length).every((match) => match.kind === "command")).toBe(true);
        expect(found.filter((match) => match.kind === "own")).toEqual([{ kind: "own", row: own[1] }]);
    });

    it("narrows as you type, best match first, and closes on a space", () => {
        expect(codeSlashMatches("/st", [], own, commands)[0]).toEqual({ kind: "command", command: "stop" });
        expect(codeSlashMatches("/sec", [], [], commands)).toEqual([
            { kind: "command", command: "security-review" }
        ]);
        expect(codeSlashMatches("/stop now", [], own, commands)).toEqual([]);
    });
});

describe("Enigma's commands on each surface", () => {
    const catalogue = [
        { name: "gate", description: "Validate changes.", argumentHint: "[task]", chat: false },
        { name: "handoff", description: "Hand over.", argumentHint: null, chat: false },
        { name: "recap", description: "Sum up.", argumentHint: null, chat: true },
        { name: "review", description: "Shadowed.", argumentHint: null, chat: true }
    ];
    const strip = ({ name, description, argumentHint }: (typeof catalogue)[number]) => ({
        name,
        description,
        argumentHint
    });

    it("offers Code every command and Chat only those that need no checkout", () => {
        expect(enigmaSlash.enigmaSlashFor(catalogue, "code")).toEqual(catalogue.map(strip));
        expect(enigmaSlash.enigmaSlashFor(catalogue, "chat").map((entry) => entry.name)).toEqual([
            "recap",
            "review"
        ]);
    });

    it("lists them after the person's own in Code, behind any name already taken", () => {
        const enigma = enigmaSlash.enigmaSlashFor(catalogue, "code");
        const own: PolarCommandRow[] = [{ id: "1", shortcut: "handoff", prompt: "Mine", choice: automaticChoice() }];
        const found = codeSlashMatches("/", [{ name: "recap", description: "skill" }], own, ["review"], enigma);
        expect(found.filter((match) => match.kind === "enigma")).toEqual([
            { kind: "enigma", command: strip(catalogue[0]!) }
        ]);
        expect(found.at(-1)?.kind).toBe("enigma");
        expect(codeSlashMatches("/ga", [], [], [], enigma)).toEqual([{ kind: "enigma", command: strip(catalogue[0]!) }]);
        expect(codeSlashMatches("/gate now", [], [], [], enigma)).toEqual([]);
    });

    it("reads back only well-formed rows from a cache", () => {
        expect(
            enigmaSlash.readEnigmaLists({ code: [{ name: "gate", description: "d" }, { name: 1 }], chat: "x" })
        ).toEqual({ code: [{ name: "gate", description: "d", argumentHint: null }], chat: [] });
        expect(enigmaSlash.readEnigmaLists(null)).toEqual(enigmaSlash.NO_ENIGMA_COMMANDS);
    });
});

describe("the commands added for Claude Code parity", () => {
    const claude = codeCommands.codeCommandsFor("thread", "claude");
    const codex = codeCommands.codeCommandsFor("thread", "codex");

    it("runs /goal, /memory, /copy and /exit in Polaris for every CLI", () => {
        for (const command of ["goal", "memory", "copy", "exit"] as const) {
            expect(codex).toContain(command);
            expect(codeCommands.forwardedText(command, "x", "claude")).toBeNull();
        }
        // Only /goal is offered at the start: the others need a session.
        const start = codeCommands.codeCommandsFor("start", null);
        expect(start).toContain("goal");
        for (const command of ["memory", "copy", "exit"] as const) expect(start).not.toContain(command);
        expect(codeCommands.codeCommandIn("/goal ship it", start)).toEqual({ command: "goal", rest: "ship it" });
    });

    it("reads a goal's condition after /goal and keeps it for the box", () => {
        expect(codeCommands.codeCommandIn("/goal all tests pass\nand lint is clean", claude)).toEqual({
            command: "goal",
            rest: "all tests pass\nand lint is clean"
        });
        expect(codeCommands.takesText("goal")).toBe(true);
    });

    it("hands /plan and /simplify to Claude Code only, with their words", () => {
        expect(codeCommands.forwardedText("plan", "fix the auth bug", "claude")).toBe("/plan fix the auth bug");
        expect(codeCommands.forwardedText("simplify", "", "claude")).toBe("/simplify");
        expect(codeCommands.forwardedText("plan", "x", "codex")).toBeNull();
        expect(codex).not.toContain("plan");
        expect(codex).not.toContain("simplify");
    });

    it("picks which answer /copy copies", () => {
        expect(codeCommands.copyIndex("")).toBe(1);
        expect(codeCommands.copyIndex(" 2 ")).toBe(2);
        expect(codeCommands.copyIndex("0")).toBeNull();
        expect(codeCommands.copyIndex("-1")).toBeNull();
        expect(codeCommands.copyIndex("two")).toBeNull();
    });

    it("sends through Chat only the commands the agent's protocol runs", () => {
        expect(codeCommands.runsInChat("compact", "claude")).toBe(true);
        expect(codeCommands.runsInChat("review", "claude")).toBe(true);
        // The Claude Code adapter lists /clear as unsupported.
        expect(codeCommands.runsInChat("clear", "claude")).toBe(false);
        // Codex's app-server reads "/compact" as words.
        expect(codeCommands.runsInChat("compact", "codex")).toBe(false);
        expect(codeCommands.runsInChat("compact", "opencode")).toBe(true);
        expect(codeCommands.runsInChat("clear", "opencode")).toBe(false);
        expect(codeCommands.runsInChat("compact", "gemini")).toBe(false);
        // Polaris's own commands are never "sent".
        expect(codeCommands.runsInChat("stop", "claude")).toBe(false);
    });

    it("gives every Polaris-run command in a session a branch of its own in Code", () => {
        const source = readFileSync(resolve(__dirname, "../../src/components/polar/polar-code.tsx"), "utf8");
        const start = source.indexOf("const runCommand = (");
        const body = source.slice(start, source.indexOf(String.fromCharCode(10) + "    };", start));
        for (const cli of ["claude", "codex", "opencode", "gemini"])
            for (const command of codeCommands.codeCommandsFor("thread", cli))
                if (!codeCommands.forwardedText(command, "", cli))
                    expect(body, `/${command} for ${cli}`).toContain(`command === "${command}"`);
        // What is left says why instead of doing nothing.
        expect(body).toContain("slash.code.notHere");
        expect(body).toContain("slash.code.notInChat");
    });
});

describe("Polaris's own agent", () => {
    it("is handed every command it answers itself, with the words after it", () => {
        const native = codeCommands.codeCommandsFor("thread", "polaris-native");
        for (const command of ["clear", "compact", "cost", "effort", "permissions", "agents", "mcp", "rewind", "add-dir", "status", "todos", "doctor", "output-style", "skills", "btw"] as const) {
            expect(native).toContain(command);
        }
        expect(codeCommands.forwardedText("compact", "keep the API", "polaris-native")).toBe("/compact keep the API");
        expect(codeCommands.forwardedText("btw", "why?", "polaris-native")).toBe("/btw why?");
        expect(codeCommands.forwardedText("rewind", "2 code", "polaris-native")).toBe("/rewind 2 code");
        // Another CLI keeps answering /btw on the screen, and lacks the native-only ones.
        expect(codeCommands.forwardedText("btw", "why?", "claude")).toBeNull();
        expect(codeCommands.codeCommandsFor("thread", "codex")).not.toContain("rewind");
        expect(codeCommands.forwardedText("effort", "high", "claude")).toBe("/effort high");
    });

    it("has a line for each new command in both languages", async () => {
        const en = (await import("../../messages/en-US/polar.json")).default as { nativeParity: { commands: Record<string, string> } };
        const es = (await import("../../messages/es-ES/polar.json")).default as { nativeParity: { commands: Record<string, string> } };
        expect(Object.keys(es.nativeParity.commands).sort()).toEqual(Object.keys(en.nativeParity.commands).sort());
        expect(Object.keys(en.nativeParity.commands)).toHaveLength(12);
    });
});

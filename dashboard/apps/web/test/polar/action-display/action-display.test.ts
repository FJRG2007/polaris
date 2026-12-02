/**
 * The action display's model: every kind of call read into one step with
 * what it acted on, consecutive steps of one family folded into a group, and
 * the group said in one line - in the present while it runs, in the past
 * with its count once it ends - in both languages, with ICU plurals. Large
 * outputs are read without splitting them.
 */

import { describe, expect, it } from "vitest";
import { createTranslator } from "@polaris/core";
import en from "../../../messages/en-US/polar.json";
import es from "../../../messages/es-ES/polar.json";
import * as display from "@/lib/polar/action-display";
import { chatStepKind } from "@/lib/polar/chat-step-group";
import { stepLine } from "@/lib/polar/step-words";
import type { CodeToolStep } from "@/lib/polar/code-steps";

const fail = (problem: unknown) => {
    throw new Error(JSON.stringify(problem));
};
const tEn = createTranslator("en-US", en, { onProblem: fail }) as never as Parameters<typeof display.groupSummary>[0];
const tEs = createTranslator("es-ES", es, { onProblem: fail }) as never as Parameters<typeof display.groupSummary>[0];

const joinEn = (parts: readonly string[]) => new Intl.ListFormat("en-US", { type: "conjunction" }).format(parts);
const joinEs = (parts: readonly string[]) => new Intl.ListFormat("es-ES", { type: "conjunction" }).format(parts);

let next = 0;
function action(name: string, input: unknown, extra: Partial<display.RawAction> = {}): display.ActionStep {
    return display.actionOf({ id: `s${next++}`, name, input, output: "", state: "done", ...extra });
}

function said(list: display.ActionStep[], t = tEn, join = joinEn): string {
    const [group] = display.actionGroups(list);
    return display.groupSummary(t, group!, (step) => stepLine(t as never, step), join);
}

function code(name: string, input: string, state: CodeToolStep["state"] = "done", output = ""): display.ActionStep {
    return display.actionFromCode({ name, kind: "other", input, output, state, ms: 10 }, `c${next++}`, "2026-11-30T10:00:00.000Z");
}

describe("reading a call", () => {
    it("reads a command, its model-written description, its output and exit code", () => {
        const step = action(
            "Bash",
            { command: "npm install", description: "Install dashboard dependencies" },
            { output: { stdout: "added 3 packages", stderr: "warn deprecated", exitCode: 0 } }
        );
        expect(step.family).toBe("command");
        expect(step.command).toBe("npm install");
        expect(step.description).toBe("Install dashboard dependencies");
        expect(step.output).toBe("added 3 packages");
        expect(step.stderr).toBe("warn deprecated");
        expect(step.exitCode).toBe(0);
    });

    it("finds the exit code a failed run ends with", () => {
        const step = code("Bash", "npm test", "failed", "FAIL a.test.ts\nExit code 1");
        expect(step.state).toBe("failed");
        expect(step.exitCode).toBe(1);
        expect(step.error).toContain("FAIL a.test.ts");
    });

    it("reads a file read with the lines it asked for", () => {
        const step = action("Read", { file_path: "/repo/src/plan.ts", offset: 10, limit: 20 });
        expect(step.family).toBe("explore");
        expect(step.path).toBe("/repo/src/plan.ts");
        expect(step.range).toEqual({ from: 10, to: 29 });
    });

    it("reads the lines a read came back with, once opened", () => {
        const step = code("Read", "src/plan.ts", "done", "    12→const a = 1;\n    13→const b = 2;");
        expect(display.outputFacts(step).lines).toEqual({ from: 12, to: 13 });
    });

    it("reads an edit's replacement, a multi-edit's list and a write's content", () => {
        expect(action("Edit", { file_path: "a.ts", old_string: "a", new_string: "b" }).edits).toEqual([{ before: "a", after: "b" }]);
        expect(
            action("MultiEdit", { file_path: "a.ts", edits: [{ old_string: "1", new_string: "2" }, { old_string: "3", new_string: "4" }] }).edits
        ).toHaveLength(2);
        expect(action("Write", { file_path: "new.ts", content: "x\ny" }).edits).toEqual([{ before: "", after: "x\ny" }]);
    });

    it("reads a stored step whose input is only the path, the pattern or the query", () => {
        expect(code("Edit", "src/a.ts").path).toBe("src/a.ts");
        expect(code("Grep", "useSteps").pattern).toBe("useSteps");
        expect(code("WebSearch", "polaris distance").query).toBe("polaris distance");
        expect(code("WebFetch", "https://nasa.gov/x").url).toBe("https://nasa.gov/x");
        expect(code("Task", "Audit the routes").description).toBe("Audit the routes");
    });

    it("reads a stored step whose input is JSON, and one whose JSON was cut short", () => {
        expect(code("Bash", JSON.stringify({ command: "ls", description: "List files" })).description).toBe("List files");
        const cut = code("mcp__github__create_issue", '{"title":"Bro');
        expect(cut.input).toBe('{"title":"Bro');
        expect(cut.args).toEqual([]);
    });

    it("reads an MCP tool's server, tool and arguments, each cut short", () => {
        const step = action("mcp__github__create_issue", { title: "Broken build", body: "x".repeat(500) });
        expect(step.family).toBe("mcp");
        expect(step.server).toBe("github");
        expect(step.tool).toBe("create_issue");
        expect(step.args[0]).toEqual(["title", "Broken build"]);
        expect(step.args[1]![1].length).toBeLessThanOrEqual(160);
    });

    it("reads a to-do list", () => {
        const step = action("TodoWrite", {
            todos: [
                { content: "Write tests", status: "completed" },
                { content: "Ship", status: "in_progress" },
                { content: "Rest", status: "pending" },
                { content: "Weird", status: "unknown" }
            ]
        });
        expect(step.todos.map((item) => item.status)).toEqual(["completed", "in_progress", "pending", "pending"]);
    });

    it("reads search hits and how many there were", () => {
        const step = code("Grep", "useSteps", "done", `Found 40 files\n${Array.from({ length: 40 }, (_, i) => `src/f${i}.ts`).join("\n")}`);
        const facts = display.outputFacts(step);
        expect(facts.hitCount).toBe(40);
        expect(facts.hits).toHaveLength(display.HITS_SHOWN);
        expect(display.outputFacts(code("Grep", "x", "done", "No matches found")).hitCount).toBe(0);
    });

    it("reads a web step's sources, each once", () => {
        const step = code("WebSearch", "polaris", "done", "https://a.org/x and https://a.org/x then https://b.org");
        expect(display.outputFacts(step).sources).toEqual(["https://a.org/x", "https://b.org"]);
    });

    it("reads a chat's own tools by what they are", () => {
        expect(chatStepKind("polar_task", {}).verb).toBe("task");
        expect(chatStepKind("web_search", { query: "a" })).toEqual({ verb: "webSearch", fields: { query: "a" } });
        expect(chatStepKind("read_tasks", {}).verb).toBe("other");
    });

    it("maps every state the chat's tool parts have", () => {
        expect(display.actionStateOfTool("input-streaming")).toBe("running");
        expect(display.actionStateOfTool("approval-requested")).toBe("waiting");
        expect(display.actionStateOfTool("output-available")).toBe("done");
        expect(display.actionStateOfTool("output-error")).toBe("failed");
        expect(display.actionStateOfTool("output-denied")).toBe("denied");
    });
});

describe("folding steps", () => {
    it("folds consecutive steps of one family and leaves the agent's housekeeping out", () => {
        const groups = display.actionGroups([
            action("Bash", { command: "a" }),
            action("Bash", { command: "b" }),
            action("ToolSearch", { query: "x" }),
            action("Read", { file_path: "a.ts" }),
            action("Grep", { pattern: "p" }),
            action("Bash", { command: "c" })
        ]);
        expect(groups.map((group) => `${group.family}x${group.steps.length}`)).toEqual(["commandx2", "explorex2", "commandx1"]);
    });

    it("folds one MCP server's tools together and keeps another server apart", () => {
        const groups = display.actionGroups([
            action("mcp__github__a", {}),
            action("mcp__github__b", {}),
            action("mcp__linear__a", {})
        ]);
        expect(groups.map((group) => group.steps.length)).toEqual([2, 1]);
    });

    it("folds subagents started side by side into one group", () => {
        const groups = display.actionGroups([
            action("Task", { description: "Audit routes" }, { state: "running" }),
            action("Task", { description: "Audit tests" }, { state: "running" })
        ]);
        expect(groups).toHaveLength(1);
        expect(said([...groups[0]!.steps])).toBe("Running 2 subagents");
    });
});

describe("saying a group", () => {
    it("counts commands in the past once done, and in the present while several run", () => {
        const done = [1, 2, 3, 4].map((n) => action("Bash", { command: `c${n}` }));
        expect(said(done)).toBe("Ran 4 commands");
        expect(said(done, tEs, joinEs)).toBe("Ejecutó 4 comandos");
        const running = [1, 2].map((n) => action("Bash", { command: `c${n}` }, { state: "running" }));
        expect(said(running)).toBe("Running 2 commands");
    });

    it("says the one running step of a run in its own words", () => {
        expect(said([action("Bash", { command: "a" }), action("Bash", { command: "npm test" }, { state: "running" })])).toBe(
            "Running npm test"
        );
    });

    it("says a single command by the model's description when it gave one", () => {
        expect(said([action("Bash", { command: "npm ci", description: "Installing dashboard dependencies" })])).toBe(
            "Installing dashboard dependencies"
        );
        expect(said([action("Bash", { command: "npm ci" })])).toBe("Ran npm ci");
    });

    it("says reading and searching in one sentence, listed in the reader's language", () => {
        const list = [
            action("Read", { file_path: "a.ts" }),
            action("Read", { file_path: "b.ts" }),
            action("Read", { file_path: "a.ts" }),
            action("Grep", { pattern: "x" }),
            action("Grep", { pattern: "y" })
        ];
        expect(said(list)).toBe("Read 2 files and searched for 2 patterns");
        expect(said(list, tEs, joinEs)).toBe("Leyó 2 archivos y buscó 2 patrones");
    });

    it("names the file when every edit was to one", () => {
        expect(said([action("Edit", { file_path: "messages/en-US/polar.json" }), action("Edit", { file_path: "messages/en-US/polar.json" })])).toBe(
            "Edited polar.json"
        );
        expect(said([action("Edit", { file_path: "a.ts" }), action("Write", { file_path: "b.ts" })])).toBe("Edited 1 file and created 1 file");
    });

    it("says twice as twice, and once as once", () => {
        expect(said([action("WebSearch", { query: "a" }), action("WebSearch", { query: "b" })])).toBe("Searched the web twice");
        expect(said([action("WebSearch", { query: "a" }), action("WebSearch", { query: "b" })], tEs, joinEs)).toBe("Buscó en la web dos veces");
        expect(said([1, 2, 3].map(() => action("WebSearch", { query: "a" })))).toBe("Searched the web 3 times");
    });

    it("counts finished subagents and a server's tools", () => {
        expect(said([action("Task", { description: "a" }), action("Task", { description: "b" })])).toBe("Ran 2 subagents");
        expect(said([action("mcp__github__a", {}), action("mcp__github__b", {})])).toBe("Used Github 2 times");
        expect(said([action("mcp__github__create_issue", {})])).toBe("Create issue on Github");
    });

    it("says a tool with no family of its own by its label and a count", () => {
        const list = [1, 2].map(() => action("read_tasks", {}, { title: "List deployments" }));
        expect(said(list)).toBe("List deployments, 2 times");
    });

    it("says the to-do list updated", () => {
        expect(said([action("TodoWrite", { todos: [] })])).toBe("Updated the to-do list");
        expect(said([action("TodoWrite", { todos: [] }, { state: "running" })], tEs, joinEs)).toBe("Actualizando las tareas");
    });
});

describe("time", () => {
    it("formats seconds, minutes and hours", () => {
        expect(display.formatElapsed(tEn, 4_200)).toBe("4s");
        expect(display.formatElapsed(tEn, 189_000)).toBe("3m 9s");
        expect(display.formatElapsed(tEn, 3_720_000)).toBe("1h 2m");
        expect(display.formatElapsed(tEs, 189_000)).toBe("3 min 9 s");
        expect(display.formatElapsed(tEn, -5)).toBe("0s");
    });

    it("takes a parallel group's wall time, not the sum of its steps", () => {
        const group = display.actionGroups([
            action("Task", {}, { startedAt: 1_000, ms: 10_000 }),
            action("Task", {}, { startedAt: 2_000, ms: 10_000 })
        ])[0]!;
        expect(display.groupElapsed(group)).toBe(11_000);
        expect(display.groupStart(group)).toBe(1_000);
    });

    it("sums what was timed when starts are unknown, and says nothing when nothing was", () => {
        const group = display.actionGroups([action("Bash", { command: "a" }, { ms: 300 }), action("Bash", { command: "b" }, { ms: 700 })])[0]!;
        expect(display.groupElapsed(group)).toBe(1_000);
        expect(display.groupElapsed(display.actionGroups([action("Bash", { command: "a" })])[0]!)).toBeNull();
    });

    it("says a group running while any step runs, waiting while one waits, failed when one failed", () => {
        const of = (...states: display.ActionState[]) =>
            display.groupState({ id: "g", family: "command", steps: states.map((state) => action("Bash", { command: "a" }, { state })) });
        expect(of("done", "running")).toBe("running");
        expect(of("running", "waiting")).toBe("waiting");
        expect(of("done", "failed")).toBe("failed");
        expect(of("done", "done")).toBe("done");
        expect(of("denied")).toBe("denied");
    });
});

describe("large outputs", () => {
    it("takes the first lines of a log of megabytes without splitting it", () => {
        const body = Array.from({ length: 200_000 }, (_, i) => `line ${i}`).join("\n");
        const started = performance.now();
        const excerpt = display.outputExcerpt(body, 12, display.OUTPUT_CHARS_OPEN);
        expect(performance.now() - started).toBeLessThan(500);
        expect(excerpt.shown.split("\n")).toHaveLength(12);
        expect(excerpt.total).toBe(200_000);
        expect(excerpt.hidden).toBe(200_000 - 12);
    });

    it("caps an excerpt's characters however few its lines", () => {
        const excerpt = display.outputExcerpt("x".repeat(500_000), 12, 1_000);
        expect(excerpt.shown).toHaveLength(1_000);
        expect(excerpt.clipped).toBe(true);
    });

    it("counts lines exactly, with or without a last newline", () => {
        expect(display.outputExcerpt("a\nb\n", 12, 100)).toMatchObject({ total: 2, hidden: 0, shown: "a\nb" });
        expect(display.outputExcerpt("a\nb\nc", 2, 100)).toMatchObject({ total: 3, hidden: 1, shown: "a\nb" });
        expect(display.outputExcerpt("", 2, 100).total).toBe(0);
    });

    it("folds thousands of steps quickly", () => {
        const list = Array.from({ length: 5_000 }, (_, i) =>
            action(i % 3 === 0 ? "Bash" : i % 3 === 1 ? "Read" : "Edit", i % 3 === 0 ? { command: `c${i}` } : { file_path: `f${i}.ts` })
        );
        const started = performance.now();
        const groups = display.actionGroups(list);
        for (const group of groups) display.groupSummary(tEn, group, (step) => stepLine(tEn as never, step), joinEn);
        expect(performance.now() - started).toBeLessThan(2_000);
        expect(groups).toHaveLength(5_000);
    });

    it("gives a group a signature that changes with what it draws", () => {
        const group = display.actionGroups([action("Bash", { command: "a" }, { id: "x" })])[0]!;
        const changed = { ...group, steps: [{ ...group.steps[0]!, state: "failed" as const }] };
        expect(display.groupSignature(group)).toBe(display.groupSignature({ ...group }));
        expect(display.groupSignature(changed)).not.toBe(display.groupSignature(group));
    });
});

describe("the catalog", () => {
    it("has every action display key in both languages", () => {
        const keys = (node: unknown, prefix = ""): string[] =>
            node && typeof node === "object"
                ? Object.entries(node).flatMap(([key, value]) => keys(value, prefix ? `${prefix}.${key}` : key))
                : [prefix];
        expect(keys(es.actionDisplay).sort()).toEqual(keys(en.actionDisplay).sort());
    });
});

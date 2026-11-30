// @vitest-environment node
/**
 * The native tools against Claude Code's documented parameters, defaults,
 * limits and errors (https://code.claude.com/docs/en/tools-reference), and
 * the session's confinement to its folders.
 */
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as tools from "@/lib/polar/native/tools";
import { nodeWorkspace, outputSince, type BackgroundProcess, type Workspace } from "@/lib/polar/native/workspace";

let base: string;
let root: string;
let outside: string;
let ws: Workspace;
let state: tools.SessionState;
let context: tools.ToolContext;

beforeEach(async () => {
    base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "polar-cc-tools-")));
    root = path.join(base, "repo");
    outside = path.join(base, "outside");
    await fs.mkdir(root);
    await fs.mkdir(outside);
    ws = nodeWorkspace(root);
    state = tools.sessionState(root);
    context = { ws, state, signal: new AbortController().signal };
});

afterEach(async () => {
    tools.stopAllBackground(state);
    await fs.rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const file = (name: string) => path.join(root, name);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("confinement to the session's folders", () => {
    it("refuses a path outside the workspace, written or reached with ..", async () => {
        await fs.writeFile(path.join(outside, "secret.txt"), "s3cret");
        for (const given of [path.join(outside, "secret.txt"), "../outside/secret.txt", "/etc/hostname"]) {
            const read = await tools.readTool.run({ file_path: given }, context);
            expect(read.isError).toBe(true);
            expect(read.text).toContain("outside the folders this session may use");
        }
        const wrote = await tools.writeTool.run({ file_path: "../outside/new.txt", content: "x" }, context);
        expect(wrote.isError).toBe(true);
        await expect(fs.stat(path.join(outside, "new.txt"))).rejects.toThrow();
        expect((await tools.globTool.run({ pattern: "*", path: outside }, context)).isError).toBe(true);
        expect((await tools.grepTool.run({ pattern: "s3cret", path: outside }, context)).isError).toBe(true);
    });

    it("refuses a symbolic link inside the checkout that leads out of it, for reading and writing", async () => {
        await fs.writeFile(path.join(outside, "secret.txt"), "s3cret");
        await fs.symlink(outside, file("link"));
        const read = await tools.readTool.run({ file_path: file("link/secret.txt") }, context);
        expect(read.isError).toBe(true);
        expect(read.text).toContain("symbolic link");
        const wrote = await tools.writeTool.run({ file_path: file("link/planted.txt"), content: "x" }, context);
        expect(wrote.isError).toBe(true);
        await expect(fs.stat(path.join(outside, "planted.txt"))).rejects.toThrow();
        const edit = await tools.editTool.run({ file_path: file("link/secret.txt"), old_string: "s3cret", new_string: "x" }, context);
        expect(edit.isError).toBe(true);
        expect(await fs.readFile(path.join(outside, "secret.txt"), "utf8")).toBe("s3cret");
    });

    it("refuses a dangling symbolic link that points out, so a write cannot create the file it names", async () => {
        // What a cloned repository can carry: a link to a file that does not exist yet.
        await fs.symlink(path.join(outside, "planted.txt"), file("dangling"));
        await fs.symlink(path.join(outside, "missing-dir", "deeper.txt"), file("dangling-deep"));
        for (const name of ["dangling", "dangling-deep"]) {
            const wrote = await tools.writeTool.run({ file_path: file(name), content: "x" }, context);
            expect(wrote.isError).toBe(true);
        }
        await expect(fs.stat(path.join(outside, "planted.txt"))).rejects.toThrow();
        await expect(fs.stat(path.join(outside, "missing-dir"))).rejects.toThrow();
        // A link that loops resolves nowhere and is refused, not taken as written.
        await fs.symlink(file("loop-b"), file("loop-a"));
        await fs.symlink(file("loop-a"), file("loop-b"));
        expect((await tools.writeTool.run({ file_path: file("loop-a"), content: "x" }, context)).isError).toBe(true);
        // A dangling link that stays inside is still a file the tools may create.
        await fs.symlink(file("later.txt"), file("inside-link"));
        expect((await tools.writeTool.run({ file_path: file("inside-link"), content: "ok" }, context)).isError).toBeFalsy();
        expect(await fs.readFile(file("later.txt"), "utf8")).toBe("ok");
    });

    it("lets the tools into an added folder, and a read-only root only for reading", async () => {
        await fs.writeFile(path.join(outside, "notes.md"), "hello");
        state.readRoots.push(outside);
        expect((await tools.readTool.run({ file_path: path.join(outside, "notes.md") }, context)).text).toContain("hello");
        expect((await tools.writeTool.run({ file_path: path.join(outside, "x.md"), content: "x" }, context)).isError).toBe(true);
        state.dirs.push(outside);
        expect((await tools.writeTool.run({ file_path: path.join(outside, "x.md"), content: "x" }, context)).isError).toBeFalsy();
        // The shell may stay in an added folder.
        await tools.bashTool.run({ command: `cd ${outside}` }, context);
        expect(state.cwd).toBe(outside);
    }, 20_000);

    it("refuses a null byte", async () => {
        expect((await tools.readTool.run({ file_path: "a\0b" }, context)).text).toContain("null byte");
    });
});

describe("Read", () => {
    it("returns 2000 lines by default, marks a cut whole read as PARTIAL, and then does not count it as read", async () => {
        await fs.writeFile(file("long.txt"), Array.from({ length: 2_500 }, (_, index) => `line ${index + 1}`).join("\n"));
        const read = await tools.readTool.run({ file_path: file("long.txt") }, context);
        expect(read.text.split("\n")[0]).toBe("     1\tline 1");
        expect(read.text).toContain("  2000\tline 2000");
        expect(read.text).not.toContain("line 2001");
        expect(read.text).toContain("[PARTIAL view: lines 1-2000 of 2500. Read on with offset 2001.]");
        expect((await tools.editTool.run({ file_path: file("long.txt"), old_string: "line 7\n", new_string: "x\n" }, context)).text).toContain("File has not been read yet");
        const page = await tools.readTool.run({ file_path: file("long.txt"), offset: 2_400, limit: 2 }, context);
        expect(page.text.startsWith("  2400\tline 2400\n  2401\tline 2401")).toBe(true);
        // A read of a range counts.
        expect((await tools.editTool.run({ file_path: file("long.txt"), old_string: "line 2400\n", new_string: "x\n" }, context)).isError).toBeFalsy();
    });

    it("refuses a whole file over 256 KB unless read in parts or with allow_large", async () => {
        await fs.writeFile(file("big.txt"), `${"a".repeat(99)}\n`.repeat(3_000));
        const whole = await tools.readTool.run({ file_path: file("big.txt") }, context);
        expect(whole.isError).toBe(true);
        expect(whole.text).toContain("exceeds the maximum allowed size (256 KB)");
        expect((await tools.readTool.run({ file_path: file("big.txt"), offset: 1, limit: 10 }, context)).isError).toBeFalsy();
        const large = await tools.readTool.run({ file_path: file("big.txt"), allow_large: true }, context);
        expect(large.isError).toBeFalsy();
        expect(large.text).toContain("  3000\t");
    });

    it("refuses a range that is more than one read returns, and binary formats by extension", async () => {
        await fs.writeFile(file("wide.txt"), `${"b".repeat(1_900)}\n`.repeat(200));
        const range = await tools.readTool.run({ file_path: file("wide.txt"), offset: 1, limit: 200 }, context);
        expect(range.isError).toBe(true);
        expect(range.text).toContain("Read fewer lines");
        await fs.writeFile(file("sheet.xlsx"), "PK");
        expect((await tools.readTool.run({ file_path: file("sheet.xlsx") }, context)).text).toContain("binary .xlsx file");
    });

    it("cuts a line past 2000 characters and notes an empty file and an offset past the end", async () => {
        await fs.writeFile(file("one.txt"), `${"c".repeat(2_100)}\nshort\n`);
        const read = await tools.readTool.run({ file_path: file("one.txt") }, context);
        expect(read.text.split("\n")[0]!.length).toBeLessThan(2_100);
        expect(read.text).toContain("[line cut]");
        expect((await tools.readTool.run({ file_path: file("one.txt"), offset: 5 }, context)).text).toContain("has 2 lines");
    });

    it("hands a subfolder's instructions over once, the first time a file there is read", async () => {
        await fs.mkdir(file("pkg"));
        await fs.writeFile(file("pkg/AGENTS.md"), "Use pnpm here.");
        await fs.writeFile(file("pkg/a.ts"), "export {}\n");
        await fs.writeFile(file("pkg/b.ts"), "export {}\n");
        expect((await tools.readTool.run({ file_path: file("pkg/a.ts") }, context)).text).toContain("Use pnpm here.");
        expect((await tools.readTool.run({ file_path: file("pkg/b.ts") }, context)).text).not.toContain("Use pnpm here.");
    });
});

describe("Write and Edit", () => {
    it("answer with Claude Code's errors: not read, not found, not unique, identical, a notebook", async () => {
        await fs.writeFile(file("a.ts"), "let a = 1;\nlet b = 1;\n");
        const edit = (input: Partial<Parameters<typeof tools.editTool.run>[0]>) =>
            tools.editTool.run({ file_path: file("a.ts"), old_string: "", new_string: "", ...input }, context);
        expect((await edit({ old_string: "a", new_string: "b" })).text).toContain("File has not been read yet");
        await tools.readTool.run({ file_path: file("a.ts") }, context);
        expect((await edit({ old_string: "zzz", new_string: "y" })).text).toContain("String to replace not found in file");
        expect((await edit({ old_string: "= 1", new_string: "= 2" })).text).toContain(
            "Found 2 matches of the string to replace, but replace_all is false"
        );
        expect((await edit({ old_string: "x", new_string: "x" })).text).toContain("No changes to make");
        await fs.writeFile(file("n.ipynb"), "{}");
        expect((await tools.editTool.run({ file_path: file("n.ipynb"), old_string: "{", new_string: "[" }, context)).text).toContain("Use the NotebookEdit tool");
    });

    it("replaces one occurrence with a numbered snippet, or all with replace_all", async () => {
        await fs.writeFile(file("a.ts"), "let a = 1;\nlet b = 1;\nlet c = 2;\n");
        await tools.readTool.run({ file_path: file("a.ts") }, context);
        const one = await tools.editTool.run({ file_path: file("a.ts"), old_string: "let c = 2;", new_string: "let c = 3;" }, context);
        expect(one.text).toContain("Here's the result of running `cat -n` on a snippet of the edited file:");
        expect(one.text).toContain("     3\tlet c = 3;");
        const all = await tools.editTool.run({ file_path: file("a.ts"), old_string: "= 1", new_string: "= 9", replace_all: true }, context);
        expect(all.text).toContain("2 replacements");
        expect(await fs.readFile(file("a.ts"), "utf8")).toBe("let a = 9;\nlet b = 9;\nlet c = 3;\n");
    });

    it("matches curly quotes the model typed straight, keeping the file's own", async () => {
        await fs.writeFile(file("q.md"), "He said “hello”.\n");
        await tools.readTool.run({ file_path: file("q.md") }, context);
        const result = await tools.editTool.run({ file_path: file("q.md"), old_string: 'said "hello"', new_string: 'said "bye"' }, context);
        expect(result.isError).toBeFalsy();
        expect(await fs.readFile(file("q.md"), "utf8")).toBe('He said "bye".\n');
        expect(tools.findInFile("it’s", "it's")).toEqual({ actual: "it’s", count: 1 });
    });

    it("creates a file with an empty old_string, and refuses to overwrite one that changed since it was read", async () => {
        expect((await tools.editTool.run({ file_path: file("new.txt"), old_string: "", new_string: "fresh" }, context)).text).toContain("Created");
        await fs.writeFile(file("w.txt"), "one");
        await tools.readTool.run({ file_path: file("w.txt") }, context);
        await wait(20);
        await fs.writeFile(file("w.txt"), "someone else");
        const time = new Date(Date.now() + 5_000);
        await fs.utimes(file("w.txt"), time, time);
        const write = await tools.writeTool.run({ file_path: file("w.txt"), content: "mine" }, context);
        expect(write.isError).toBe(true);
        expect(write.text).toContain("modified since it was read");
    });
});

describe("Grep", () => {
    beforeEach(async () => {
        await fs.mkdir(file("src"));
        await fs.writeFile(file("src/a.ts"), "one\nfoo two\nthree\nfour\nfoo five\n");
        await fs.writeFile(file("src/b.py"), "foo\nbar\n");
        await fs.writeFile(file("src/c.md"), "start\nmiddle\nend\n");
        const old = new Date(2001, 1, 1);
        await fs.utimes(file("src/b.py"), old, old);
    });
    const both = async (input: Parameters<typeof tools.grepTool.run>[0]) => {
        const built = (await tools.grepFallbackForTests(input, root, ws, context.signal)).text;
        const rg = (await tools.grepTool.run(input, context)).text;
        return { built, rg };
    };

    it("lists files newest first by default, with the same answer through ripgrep and without", async () => {
        const { built, rg } = await both({ pattern: "foo" });
        expect(built.split("\n")).toEqual([file("src/a.ts"), file("src/b.py")]);
        expect(rg.split("\n")).toEqual([file("src/a.ts"), file("src/b.py")]);
    });

    it("shows context lines with -A, -B, -C and context", async () => {
        const { built, rg } = await both({ pattern: "three", output_mode: "content", context: 1, path: "src/a.ts" });
        for (const text of [built, rg]) {
            expect(text).toContain("2-foo two");
            expect(text).toContain("3:three");
            expect(text).toContain("4-four");
        }
        const after = await tools.grepFallbackForTests({ pattern: "one", output_mode: "content", "-A": 1, path: "src/a.ts" }, root, ws, context.signal);
        expect(after.text.split("\n")).toHaveLength(2);
    });

    it("pages with head_limit and offset, says there is more, and answers past the end", async () => {
        const first = await tools.grepFallbackForTests({ pattern: "o", output_mode: "content", head_limit: 2 }, root, ws, context.signal);
        expect(first.text).toContain("pass offset 2 to see them");
        const past = await tools.grepFallbackForTests({ pattern: "o", output_mode: "content", offset: 99 }, root, ws, context.signal);
        expect(past.text).toBe("No entries at this offset.");
    });

    it("counts with a total over every file even when paged, and splits a glob list", async () => {
        const counted = await tools.grepFallbackForTests({ pattern: "foo", output_mode: "count", head_limit: 1 }, root, ws, context.signal);
        expect(counted.text).toContain("Total: 3");
        const listed = await tools.grepFallbackForTests({ pattern: "foo|start", glob: "*.py, *.md" }, root, ws, context.signal);
        expect(listed.text.split("\n").sort()).toEqual([file("src/b.py"), file("src/c.md")].sort());
        expect(tools.splitGlobs("*.{ts,tsx} *.py,*.md")).toEqual(["*.{ts,tsx}", "*.py", "*.md"]);
    });

    it("matches across lines with multiline", async () => {
        const { built, rg } = await both({ pattern: "start\\nmiddle", multiline: true });
        expect(built).toContain("src/c.md");
        expect(rg).toContain("src/c.md");
        expect((await tools.grepFallbackForTests({ pattern: "start\\nmiddle" }, root, ws, context.signal)).text).toBe("No files found.");
    });
});

describe("Glob", () => {
    it("caps at 100, newest first, and says the results were cut", async () => {
        await fs.mkdir(file("many"));
        for (let index = 0; index < 120; index++) await fs.writeFile(file(`many/f${index}.txt`), "");
        const latest = new Date(Date.now() + 60_000);
        await fs.utimes(file("many/f7.txt"), latest, latest);
        const found = (await tools.globTool.run({ pattern: "**/*.txt" }, context)).text.split("\n");
        expect(found[0]).toBe(file("many/f7.txt"));
        expect(found.filter((line) => line.startsWith("/"))).toHaveLength(100);
        expect(found.at(-1)).toContain("Results are truncated: 120 matched");
        // "undefined" for path is the default folder, as Claude Code's description asks.
        expect((await tools.globTool.run({ pattern: "many/f1.txt", path: "undefined" }, context)).text).toBe(file("many/f1.txt"));
    });
});

describe("Bash", () => {
    it("treats exit 1 from a search as an answer, and a failure as a head-and-tail excerpt", async () => {
        await fs.writeFile(file("x.txt"), "abc\n");
        const none = await tools.bashTool.run({ command: "grep zzz x.txt" }, context);
        expect(none.isError).toBeFalsy();
        expect(none.text).toContain("not a failure");
        const loud = await tools.bashTool.run({ command: "yes boom | head -c 40000; exit 4" }, context);
        expect(loud.isError).toBe(true);
        expect(loud.text.length).toBeLessThan(tools.BASH_FAILURE_MAX_CHARS + 200);
        expect(loud.text).toContain("characters cut");
        expect(loud.text).toContain("Exit code 4");
        expect(tools.benignExit("git diff --stat", 1)).toBe(true);
        expect(tools.benignExit("npm test", 1)).toBe(false);
        expect(tools.benignExit("cat a | grep x", 1)).toBe(true);
    }, 20_000);

    it("saves a long valid output to a file Read can open, and shows its beginning", async () => {
        const result = await tools.bashTool.run({ command: "seq 1 20000" }, context);
        expect(result.isError).toBeFalsy();
        const saved = /saved to (\S+);/.exec(result.text)?.[1];
        expect(saved).toBeTruthy();
        expect(result.text.startsWith("1\n2\n3")).toBe(true);
        const read = await tools.readTool.run({ file_path: saved!, offset: 19_999, limit: 2 }, context);
        expect(read.text).toContain("19999");
        // The saved outputs go with the session.
        tools.stopAllBackground(state);
        await wait(50);
        await expect(fs.stat(saved!)).rejects.toThrow();
    }, 20_000);

    it("moves a command still running at its timeout to the background, but stops a sleep", async () => {
        const moved = await tools.bashTool.run({ command: "echo started; sleep 1; echo finished", timeout: 300 }, context);
        expect(moved.isError).toBeFalsy();
        expect(moved.text).toContain("did not complete within its 0s timeout and was moved to the background");
        const id = /ID: (shell_\d+)/.exec(moved.text)![1]!;
        let output = "";
        for (let attempt = 0; attempt < 40 && !output.includes("exited"); attempt++) {
            await wait(100);
            output += (await tools.bashOutputTool.run({ bash_id: id }, context)).text;
        }
        expect(output).toContain("started");
        expect(output).toContain("finished");
        expect(output).toContain("exited with code 0");
        const slept = await tools.bashTool.run({ command: "sleep 5", timeout: 200 }, context);
        expect(slept.isError).toBe(true);
        expect(slept.text).toContain("timed out");
    }, 20_000);

    it("tells the model once when a background command ends, and stops one past its limit", async () => {
        const started = await tools.bashTool.run({ command: "echo hi", run_in_background: true, description: "Say hi" }, context);
        expect(started.text).toContain("shell_1");
        await wait(300);
        expect(tools.drainShells(state)).toContain('Background command "Say hi" (shell_1) exited with code 0');
        expect(tools.drainShells(state)).toBeNull();
        await tools.bashTool.run({ command: "sleep 30", run_in_background: true, timeout: 1 }, context);
        await wait(20);
        expect(tools.drainShells(state)).toContain("reaching its background time limit");
    }, 20_000);
});

/** A background process a test drives. */
function fakeProcess(): BackgroundProcess & { push(text: string): void } {
    let out = "";
    let dropped = 0;
    let killed = false;
    return {
        pid: 1,
        output: () => out,
        dropped: () => dropped,
        exitCode: () => (killed ? null : undefined),
        running: () => !killed,
        kill: () => void (killed = true),
        push(text: string) {
            out += text;
            if (out.length > 10) {
                dropped += out.length - 10;
                out = out.slice(-10);
            }
        }
    };
}

describe("background command limits", () => {
    it(`runs at most ${tools.BACKGROUND_SHELLS_MOST} at once, and stops them all with the session`, async () => {
        const made: ReturnType<typeof fakeProcess>[] = [];
        const fake: Workspace = { ...ws, spawnBackground: () => made[made.push(fakeProcess()) - 1]! };
        const fakeContext = { ...context, ws: fake };
        for (let index = 0; index < tools.BACKGROUND_SHELLS_MOST; index++) {
            expect((await tools.bashTool.run({ command: `job ${index}`, run_in_background: true }, fakeContext)).isError).toBeFalsy();
        }
        const over = await tools.bashTool.run({ command: "one more", run_in_background: true }, fakeContext);
        expect(over.isError).toBe(true);
        expect(over.text).toContain(`${tools.BACKGROUND_SHELLS_MOST} background commands are already running`);
        tools.stopAllBackground(state);
        expect(made.every((proc) => !proc.running())).toBe(true);
        expect(state.shells.size).toBe(0);
    });

    it("keeps reading at the right place when the buffer rolls, and says what was lost", () => {
        const proc = fakeProcess();
        proc.push("abcdef");
        let since = outputSince(proc, 0);
        expect(since.text).toBe("abcdef");
        proc.push("ghijklmnop");
        since = outputSince(proc, since.next);
        expect(since.text).toBe("ghijklmnop");
        expect(since.lost).toBe(0);
        proc.push("0123456789XYZ");
        since = outputSince(proc, 6);
        expect(since.lost).toBeGreaterThan(0);
    });
});

describe("AskUserQuestion and plan mode", () => {
    it("takes 1-4 questions of 2-4 options with previews, and answers in Claude Code's form", async () => {
        const schema = tools.askUserQuestionTool.schema;
        const option = (label: string) => ({ label, description: `${label} it`, preview: "```ts\ncode\n```" });
        expect(schema.safeParse({ questions: [{ question: "Which?", header: "Lib", multiSelect: true, options: [option("A"), option("B")] }] }).success).toBe(true);
        expect(schema.safeParse({ questions: [{ question: "Which?", options: [option("A")] }] }).success).toBe(false);
        expect(schema.safeParse({ questions: [{ question: "Which?", options: ["A", "B", "C", "D", "E"].map(option) }] }).success).toBe(false);
        const answered = await tools.askUserQuestionTool.run(
            { questions: [{ question: "Which?", options: [option("A"), option("B")] }] },
            { ...context, answer: { answers: { "Which?": "B" } } }
        );
        expect(answered.text).toBe('User has answered your questions: "Which?"="B". You can now continue with the user\'s answers in mind.');
    });

    it("EnterPlanMode remembers the mode it left and ExitPlanMode goes back to it", async () => {
        const { enterPlanModeTool } = await import("@/lib/polar/native/task-tools");
        state.mode = "acceptEdits";
        await enterPlanModeTool.run({}, context);
        expect(state.mode).toBe("plan");
        await tools.exitPlanModeTool.run({ plan: "1. Do it" }, context);
        expect(state.mode).toBe("acceptEdits");
    });
});

describe("Agent", () => {
    it("is the tool Claude Code calls Agent, takes Task as its old name, and checks the type and the id to resume", async () => {
        expect(tools.NATIVE_TOOLS.map((entry) => entry.name)).toContain("Agent");
        expect(tools.NATIVE_TOOLS.map((entry) => entry.name)).not.toContain("Task");
        expect(tools.TOOL_ALIASES.Task).toBe("Agent");
        const asked: unknown[] = [];
        const withChild = { ...context, subagent: async (input: unknown) => (asked.push(input), "report") };
        expect((await tools.taskTool.run({ description: "x", prompt: "y", subagent_type: "Nope" }, withChild)).text).toContain(
            "Agent type 'Nope' not found. Available agents: general-purpose, Explore, Plan"
        );
        expect((await tools.taskTool.run({ description: "x", prompt: "y", resume: "abc" }, withChild)).text).toContain("No agent with ID abc");
        expect((await tools.taskTool.run({ description: "x", prompt: "y", subagent_type: "Plan" }, withChild)).text).toBe("report");
        expect(tools.subagentTools("Plan").map((entry) => entry.name)).not.toContain("Edit");
    });

    it("gives a custom type its tools less the disallowed ones", () => {
        const types = [{ name: "fixer", description: "Fixes", tools: ["Read", "Edit", "Bash"], disallowedTools: ["Bash"], prompt: "", source: "x.md" }];
        expect(tools.subagentTools("fixer", types).map((entry) => entry.name)).toEqual(["Read", "Edit"]);
        expect(tools.agentTool.describe!({ ...state, subagentTypes: types })).toContain("- fixer: Fixes (Tools: Read, Edit, Bash)");
    });
});

// @vitest-environment node
/**
 * The pure pieces behind the native engine's Claude Code parity: scheduled
 * prompts, the address guard, tool search, the model wire, instruction
 * files, subagent types, worktrees and custom commands.
 */
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { jsonSchema } from "ai";
import * as tools from "@/lib/polar/native/tools";
import { cronMatches, dueCrons, parseCron, cronCreateTool, cronListTool, cronDeleteTool, CRONS_MOST } from "@/lib/polar/native/cron";
import { refusedAddress } from "@/lib/polar/native/addresses";
import { deferredTools, searchTools, toolSearchTool, DEFER_AT_TOOLS } from "@/lib/polar/native/tool-search";
import { cacheMarked, callOptions, contextWindowFor, isContextOverflow, readEffort, wireFor, withoutEarlierReasoning } from "@/lib/polar/native/model-wire";
import { discoverAllRules, importsIn, nestedMemoryFor, rulePaths } from "@/lib/polar/native/rules";
import { discoverSubagentTypes, readSubagentFile } from "@/lib/polar/native/agent-tool";
import { enterWorktreeTool, exitWorktreeTool, worktreeName } from "@/lib/polar/native/worktree";
import { commandsAsSkills, discoverCommands, expandCommand, fillArguments, parseCommandLine } from "@/lib/polar/native/commands";
import { nodeWorkspace, type Workspace } from "@/lib/polar/native/workspace";
import { webFetchTool } from "@/lib/polar/native/web";
import { monitorTool } from "@/lib/polar/native/monitor";
import { confine } from "@/lib/polar/native/paths";
import type { ModelMessage } from "ai";

let base: string;
let ws: Workspace;
let state: tools.SessionState;

beforeEach(async () => {
    base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "polar-cc-pieces-")));
    ws = nodeWorkspace(base);
    state = tools.sessionState(base);
});
afterEach(async () => {
    tools.stopAllBackground(state);
    await fs.rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});
const context = () => ({ ws, state, signal: new AbortController().signal });
const write = async (file: string, text: string) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
};

describe("CronCreate, CronList, CronDelete", () => {
    it("reads 5-field expressions with lists, ranges and steps, and refuses the rest", () => {
        const every5 = parseCron("*/5 * * * *")!;
        expect(cronMatches(every5, new Date(2026, 0, 1, 10, 15))).toBe(true);
        expect(cronMatches(every5, new Date(2026, 0, 1, 10, 16))).toBe(false);
        const weekdays = parseCron("30 9 * * 1-5")!;
        expect(cronMatches(weekdays, new Date(2026, 10, 30, 9, 30))).toBe(true); // a Monday
        expect(cronMatches(weekdays, new Date(2026, 10, 29, 9, 30))).toBe(false); // a Sunday
        expect(cronMatches(parseCron("0 0 * * 7")!, new Date(2026, 10, 29, 0, 0))).toBe(true);
        for (const bad of ["* * * *", "61 * * * *", "*/0 * * * *", "a b c d e"]) expect(parseCron(bad)).toBeNull();
    });

    it("fires a due prompt once a minute, forgets a one-shot after it fires, and lists and deletes", async () => {
        await cronCreateTool.run({ cron: "* * * * *", prompt: "check the build" }, context());
        await cronCreateTool.run({ cron: "* * * * *", prompt: "once", recurring: false }, context());
        expect((await cronListTool.run({}, context())).text).toContain("cron_1");
        const now = Date.now();
        expect(dueCrons(state, now)).toEqual(["check the build", "once"]);
        expect(dueCrons(state, now)).toEqual([]);
        expect(state.crons.has("cron_2")).toBe(false);
        expect((await cronDeleteTool.run({ id: "cron_1" }, context())).text).toContain("Cancelled");
        expect((await cronCreateTool.run({ cron: "nonsense here", prompt: "x" }, context())).isError).toBe(true);
        for (let index = 0; index < CRONS_MOST; index++) await cronCreateTool.run({ cron: "0 0 * * *", prompt: `p${index}` }, context());
        expect((await cronCreateTool.run({ cron: "0 0 * * *", prompt: "one more" }, context())).isError).toBe(true);
    });

    it("ends a recurring prompt after seven days", async () => {
        await cronCreateTool.run({ cron: "* * * * *", prompt: "old" }, context());
        expect(dueCrons(state, Date.now() + 8 * 86_400_000)).toEqual([]);
        expect(state.crons.size).toBe(0);
    });
});

describe("the address guard", () => {
    it("refuses private, loopback, metadata and obfuscated addresses for WebFetch, and keeps public ones", () => {
        const web = { schemes: ["https"] };
        for (const bad of [
            "https://localhost/x",
            "https://127.0.0.1/",
            "https://10.0.0.5/",
            "https://192.168.1.1/",
            "https://169.254.169.254/latest/meta-data",
            "https://[::1]/",
            "https://[fd00:ec2::254]/",
            "https://2130706433/",
            "https://0x7f.1/",
            "https://intranet/",
            "https://printer.local/",
            "https://user:pass@example.com/",
            "file:///etc/passwd"
        ]) {
            expect(refusedAddress(bad, web), bad).not.toBeNull();
        }
        expect(refusedAddress("https://docs.example.com/page", web)).toBeNull();
        expect(refusedAddress("https://93.184.216.34/", web)).toBeNull();
    });

    it("lets a Monitor socket watch loopback, never metadata", async () => {
        const sockets = { schemes: ["ws", "wss"], allowLoopback: true };
        expect(refusedAddress("ws://127.0.0.1:3000/events", sockets)).toBeNull();
        expect(refusedAddress("ws://localhost:3000/", sockets)).toBeNull();
        expect(refusedAddress("ws://169.254.169.254/", sockets)).not.toBeNull();
        const watch = await monitorTool.run({ description: "meta", ws: { url: "ws://169.254.169.254/" } } as never, context());
        expect(watch.isError).toBe(true);
    });

    it("WebFetch refuses before asking Polaris", async () => {
        let asked = false;
        const web = { fetch: async () => ((asked = true), { ok: false as const, text: "no" }), search: async () => ({ ok: false as const, text: "no" }) };
        const result = await webFetchTool.run({ url: "http://169.254.169.254/latest", prompt: "x" }, { ...context(), web });
        expect(result.isError).toBe(true);
        expect(asked).toBe(false);
    });
});

describe("paths", () => {
    it("confines as written when the workspace cannot follow links", async () => {
        const plain = { platform: "linux" as const };
        expect(await confine(plain, "/repo/src", { root: "/repo", dirs: [], readOnly: [] }, "../a.ts", "write")).toEqual({ path: "/repo/a.ts" });
        expect(await confine(plain, "/repo", { root: "/repo", dirs: [], readOnly: [] }, "../../etc/passwd", "read")).toHaveProperty("error");
        expect(await confine(plain, "/repo", { root: "/repo", dirs: [], readOnly: ["/skills"] }, "/skills/x/SKILL.md", "read")).toEqual({ path: "/skills/x/SKILL.md" });
        expect(await confine(plain, "/repo", { root: "/repo", dirs: [], readOnly: ["/skills"] }, "/skills/x/SKILL.md", "write")).toHaveProperty("error");
        // A sibling whose name starts like the root is not inside it.
        expect(await confine(plain, "/repo", { root: "/repo", dirs: [], readOnly: [] }, "/repo-evil/x", "read")).toHaveProperty("error");
    });
});

function mcpTool(name: string, description: string, size = 10): tools.NativeTool<never> {
    return {
        name,
        description,
        schema: { safeParse: (value: unknown) => ({ success: true, data: value }) } as never,
        declared: jsonSchema({ type: "object", properties: { x: { type: "string", description: "p".repeat(size) } } }),
        gate: "mcp",
        writes: true,
        run: async () => ({ text: "ran" })
    } as tools.NativeTool<never>;
}

describe("ToolSearch", () => {
    const catalog = [mcpTool("mcp__slack__send_message", "Send a message to a Slack channel"), mcpTool("mcp__slack__list_channels", "List channels"), mcpTool("mcp__github__create_issue", "Create a GitHub issue")];

    it("selects by name, ranks keywords, and requires +words in the name", () => {
        expect(searchTools("select:mcp__github__create_issue,mcp__nope", catalog, 5).map((entry) => entry.name)).toEqual(["mcp__github__create_issue"]);
        expect(searchTools("slack message", catalog, 5)[0]!.name).toBe("mcp__slack__send_message");
        expect(searchTools("+github issue", catalog, 5).map((entry) => entry.name)).toEqual(["mcp__github__create_issue"]);
        expect(searchTools("+slack", catalog, 1)).toHaveLength(1);
    });

    it("defers MCP tools only once they are many or large, and loads what it finds", async () => {
        expect(deferredTools(catalog)).toEqual([]);
        const many = Array.from({ length: DEFER_AT_TOOLS + 1 }, (_, index) => mcpTool(`mcp__s__t${index}`, "a tool"));
        expect(deferredTools(many)).toHaveLength(DEFER_AT_TOOLS + 1);
        expect(deferredTools([mcpTool("mcp__big__one", "huge", 90_000)])).toHaveLength(1);
        const found = await toolSearchTool.run({ query: "select:mcp__s__t3" }, { ...context(), deferred: { tools: many } });
        expect(found.text).toContain('"name":"mcp__s__t3"');
        expect(state.loadedTools.has("mcp__s__t3")).toBe(true);
    });
});

describe("the model wire", () => {
    it("speaks Anthropic's wire to Claude models and passes effort as each wire's own option", () => {
        expect(wireFor("anthropic/claude-sonnet-4-5")).toBe("anthropic");
        expect(wireFor("claude-opus-4-8")).toBe("anthropic");
        expect(wireFor("openai/gpt-5")).toBe("openai-compatible");
        expect(wireFor("balanced")).toBe("openai-compatible");
        expect(callOptions("anthropic", "high")).toEqual({ anthropic: { effort: "high" } });
        expect(callOptions("openai-compatible", "max")).toEqual({ polaris: { reasoningEffort: "xhigh" } });
        expect(callOptions("anthropic", null)).toBeNull();
        expect(readEffort(" XHigh ")).toBe("xhigh");
        expect(readEffort("turbo")).toBeNull();
        expect(contextWindowFor("anthropic/claude-sonnet-4-5")).toBe(200_000);
        expect(contextWindowFor("mystery")).toBeNull();
        expect(isContextOverflow(new Error("prompt is too long: 210000 tokens > 200000 maximum"))).toBe(true);
        expect(isContextOverflow(new Error("rate limited"))).toBe(false);
    });

    it("sets a cache breakpoint on the system prompt and the newest message, changing nothing it was given", () => {
        const messages: ModelMessage[] = [
            { role: "user", content: "a" },
            { role: "assistant", content: "b" },
            { role: "user", content: "c" }
        ];
        const marked = cacheMarked("SYSTEM", messages);
        expect(marked.system).toMatchObject({ role: "system", content: "SYSTEM", providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } });
        expect(marked.messages[2]!.providerOptions).toEqual({ anthropic: { cacheControl: { type: "ephemeral" } } });
        expect(marked.messages[0]!.providerOptions).toBeUndefined();
        expect(messages[2]!.providerOptions).toBeUndefined();
    });

    it("drops the reasoning of earlier turns and keeps the current turn's", () => {
        const messages: ModelMessage[] = [
            { role: "user", content: "first" },
            { role: "assistant", content: [{ type: "reasoning", text: "old thought" }, { type: "text", text: "answer" }] },
            { role: "assistant", content: [{ type: "reasoning", text: "only thought" }] },
            { role: "user", content: "second" },
            { role: "assistant", content: [{ type: "reasoning", text: "new thought" }, { type: "tool-call", toolCallId: "1", toolName: "Read", input: {} }] }
        ];
        const sent = withoutEarlierReasoning(messages, 3);
        expect(JSON.stringify(sent)).not.toContain("old thought");
        expect(JSON.stringify(sent)).not.toContain("only thought");
        expect(JSON.stringify(sent)).toContain("new thought");
        expect(sent).toHaveLength(4);
    });
});

describe("instruction files", () => {
    it("reads CLAUDE.local.md, unconditional .claude/rules, @imports inside the checkout, and holds path-scoped rules back", async () => {
        const repo = path.join(base, "repo");
        const home = path.join(base, "home");
        await fs.mkdir(path.join(repo, ".git"), { recursive: true });
        await write(path.join(repo, "CLAUDE.md"), "Main rules. See @docs/style.md and @../../etc/passwd and `@not/an/import.md`.");
        await write(path.join(repo, "docs", "style.md"), "STYLE-RULES");
        await write(path.join(repo, "CLAUDE.local.md"), "MY-NOTES");
        await write(path.join(repo, ".claude", "rules", "always.md"), "ALWAYS-RULE");
        await write(path.join(repo, ".claude", "rules", "api.md"), "---\npaths:\n  - src/api/**/*.ts\n---\nAPI-RULE");
        await fs.mkdir(home, { recursive: true });
        const found = discoverAllRules({ cwd: repo, home });
        const texts = found.always.map((rule) => rule.text);
        expect(texts).toEqual(expect.arrayContaining([expect.stringContaining("Main rules"), "STYLE-RULES", "MY-NOTES", "ALWAYS-RULE"]));
        expect(texts.join()).not.toContain("API-RULE");
        expect(found.scoped).toHaveLength(1);
        expect(found.scoped[0]!.globs).toEqual(["src/api/**/*.ts"]);
        expect(importsIn("@a.md and @scope/pkg\n```\n@b.md\n```")).toEqual(["a.md"]);
        expect(rulePaths("---\npaths: \"*.ts\", lib/**\n---\nx").globs).toEqual(["*.ts", "lib/**"]);

        const rws = nodeWorkspace(repo);
        const nested = { memoryLoaded: new Set<string>(), pathRules: found.scoped };
        await write(path.join(repo, "src", "api", "users.ts"), "export {}");
        const reminder = await nestedMemoryFor(rws, nested, path.join(repo, "src", "api", "users.ts"));
        expect(reminder).toContain("API-RULE");
        expect(await nestedMemoryFor(rws, nested, path.join(repo, "src", "api", "users.ts"))).toBe("");
    });
});

describe("subagent types", () => {
    it("reads .claude/agents files and never replaces a built-in type", async () => {
        const type = readSubagentFile("---\nname: reviewer\ndescription: Reviews code\ntools: Read, Grep\nmodel: inherit\nmaxTurns: 12\n---\nYou review.", "/x/reviewer.md");
        expect(type).toEqual({ name: "reviewer", description: "Reviews code", tools: ["Read", "Grep"], model: "inherit", maxTurns: 12, prompt: "You review.", source: "/x/reviewer.md" });
        expect(readSubagentFile("no frontmatter", "/x/a.md")).toBeNull();
        await write(path.join(base, ".claude", "agents", "Explore.md"), "---\nname: Explore\ndescription: mine\n---\nx");
        await write(path.join(base, ".claude", "agents", "tester.md"), "---\ndescription: Runs tests\n---\nYou test.");
        const types = await discoverSubagentTypes(ws, [path.join(base, ".claude", "agents")]);
        expect(types.map((entry) => entry.name)).toEqual(["tester"]);
    });
});

describe("worktrees", () => {
    it("enters a new worktree under .claude/worktrees, refuses to remove one with work, and leaves", async () => {
        const git = (...args: string[]) => execFileSync("git", args, { cwd: base, stdio: "pipe" });
        git("init", "-q", "-b", "main");
        git("-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
        const entered = await enterWorktreeTool.run({ name: "feature x" }, context());
        expect(entered.isError).toBeFalsy();
        expect(state.cwd).toBe(path.join(base, ".claude", "worktrees", "feature-x"));
        expect(state.worktree?.branch).toBe("worktree-feature-x");
        expect((await fs.readFile(path.join(base, ".git", "info", "exclude"), "utf8")).includes(".claude/worktrees/")).toBe(true);
        expect((await enterWorktreeTool.run({}, context())).isError).toBe(true);
        await fs.writeFile(path.join(state.cwd, "wip.txt"), "work");
        const refused = await exitWorktreeTool.run({ action: "remove" }, context());
        expect(refused.isError).toBe(true);
        expect(refused.text).toContain("changed or untracked files");
        const removed = await exitWorktreeTool.run({ action: "remove", discard_changes: true }, context());
        expect(removed.isError).toBeFalsy();
        expect(state.cwd).toBe(base);
        await expect(fs.stat(path.join(base, ".claude", "worktrees", "feature-x"))).rejects.toThrow();
        expect(worktreeName("../../evil")).toBe("evil");
        expect(worktreeName("")).toMatch(/^wt-/);
    }, 30_000);
});

describe("custom commands", () => {
    it("parses a command line, and fills $ARGUMENTS, $ARGUMENTS[n] and $1", () => {
        expect(parseCommandLine("/compact keep the API notes")).toEqual({ name: "compact", args: "keep the API notes" });
        expect(parseCommandLine("/quit")).toEqual({ name: "exit", args: "" });
        expect(parseCommandLine("/usr/bin/env is broken")).toBeNull();
        expect(parseCommandLine("plain words")).toBeNull();
        expect(fillArguments("Fix $1 in $2 ($ARGUMENTS)", 'issue-12 "src/a b.ts"')).toBe('Fix issue-12 in src/a b.ts (issue-12 "src/a b.ts")');
        expect(fillArguments("Second: $ARGUMENTS[1]", "a b")).toBe("Second: b");
        expect(fillArguments("No placeholder.", "extra")).toBe("No placeholder.\n\nARGUMENTS: extra");
    });

    it("discovers namespaced commands, runs !` lines only with Bash allowed, inlines @files, and offers model-invocable ones as skills", async () => {
        const dir = path.join(base, ".claude", "commands");
        await write(path.join(dir, "fix-issue.md"), "---\ndescription: Fix an issue\nargument-hint: <number>\nallowed-tools: Bash(git status:*)\n---\nIssue $1. Status: !`echo clean` See @notes.txt");
        await write(path.join(dir, "frontend", "button.md"), "---\ndisable-model-invocation: true\n---\nMake a button !`echo nope`");
        await write(path.join(dir, "help.md"), "shadows a built-in");
        await write(path.join(base, "notes.txt"), "NOTE-BODY");
        const commands = await discoverCommands(ws, [{ dir, scope: "project" }]);
        expect(commands.map((command) => command.name)).toEqual(["fix-issue", "frontend:button"]);
        const fix = commands[0]!;
        expect(fix.argumentHint).toBe("<number>");
        const expanded = await expandCommand(fix, "42", ws, state);
        expect(expanded).toContain("Issue 42. Status: clean");
        expect(expanded).toContain("NOTE-BODY");
        expect(await expandCommand(commands[1]!, "", ws, state)).toContain("!`echo nope`");
        expect(commandsAsSkills(commands).map((skill) => skill.name)).toEqual(["fix-issue"]);
    });
});

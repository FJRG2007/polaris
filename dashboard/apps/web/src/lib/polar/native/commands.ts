/**
 * The slash commands Polaris's own agent answers itself, with Claude Code's
 * names and arguments (https://code.claude.com/docs/en/commands), and the
 * person's and the repository's own commands from `.claude/commands`.
 *
 * A line that starts with "/" is looked up here before it becomes a prompt:
 * - commands that act on the session (/clear, /compact [focus], /model,
 *   /effort, /plan, /add-dir, /rewind, /config, /output-style, /exit) do so;
 * - commands that report (/help, /context, /cost, /status, /permissions,
 *   /memory, /agents, /hooks, /mcp, /skills, /todos, /doctor, /resume) print
 *   an answer;
 * - /btw asks the conversation a side question that stays out of it;
 * - /init, /review, /security-review, /simplify and a custom command become
 *   a prompt for the model, as Claude Code expands them.
 *
 * What a command answers is printed and recorded in the transcript as a
 * local command (`TranscriptWriter.localCommand`), so the session's history
 * in Polar Code shows it, and a resume never hands it to the model.
 *
 * A custom command is a Markdown file: `.claude/commands/<name>.md` (a
 * subfolder is a namespace, `frontend/button.md` is `/frontend:button`), with
 * optional frontmatter `description`, `argument-hint`, `allowed-tools`,
 * `model` and `disable-model-invocation`. Its body takes `$ARGUMENTS`, `$1` to
 * `$9`, `@path` to inline a file of the workspace, and - only when
 * `allowed-tools` lists Bash - `` !`command` `` lines run before it is sent.
 *
 * Server-free.
 */

import * as path from "node:path";
import type { NativeSession } from "@/lib/polar/native/engine";
import { conversationText } from "@/lib/polar/native/engine";
import { readSkillFile, type NativeSkill } from "@/lib/polar/native/skills";
import { BUILT_IN_TYPES } from "@/lib/polar/native/agent-tool";
import { EFFORT_LEVELS, readEffort } from "@/lib/polar/native/model-wire";
import { PERMISSION_MODES, type PermissionMode } from "@/lib/polar/native/tools";
import { confineIn } from "@/lib/polar/native/paths";
import type { Workspace } from "@/lib/polar/native/workspace";
import type { RuleFile } from "@/lib/polar/native/rules";
import { findRewindPoint, isRewindRef } from "@/lib/polar/code-rewind";

/** A command file from `.claude/commands`. */
export interface CustomCommand {
    readonly name: string;
    readonly description: string;
    readonly argumentHint: string;
    readonly allowedTools: readonly string[];
    readonly model: string | null;
    readonly modelInvocable: boolean;
    readonly file: string;
    /** "project" or "user". */
    readonly scope: "project" | "user";
}

/** An output style: instructions added to the system prompt. */
export interface OutputStyle {
    readonly name: string;
    readonly description: string;
    readonly prompt: string;
}

/** The built-in styles, as Claude Code offers them. */
export const OUTPUT_STYLES: readonly OutputStyle[] = [
    { name: "default", description: "Concise answers focused on getting the work done.", prompt: "" },
    {
        name: "explanatory",
        description: "Explains the choices it makes and the codebase's patterns while it works.",
        prompt: "Between steps, add short educational insights about the implementation choices you make and the patterns of this codebase, each set off as a brief \"Insight\" block of two or three points. Keep doing the task completely; the insights are in addition to it, never instead of it."
    },
    {
        name: "learning",
        description: "Works with you: asks you to write small, meaningful pieces of code yourself.",
        prompt: "Work collaboratively so the user learns. For small, meaningful pieces of logic (5-10 lines: a decision, a condition, a key algorithm step), leave a TODO(human) marker in the code and ask the user to write that part, explaining what it must do and why. Do the surrounding work yourself, and add short educational insights about your choices."
    }
];

/** What the agent's prompt loop gives the commands. */
export interface CommandHost {
    readonly session: NativeSession;
    readonly ws: Workspace;
    readonly conversationId: string;
    readonly transcriptPath: string;
    /** The instruction files the session started with. */
    readonly memory: readonly RuleFile[];
    readonly skills: readonly NativeSkill[];
    readonly commands: readonly CustomCommand[];
    readonly outputStyles: readonly OutputStyle[];
    readonly mcpServers: readonly { readonly name: string; readonly tools: number }[];
    /** The hooks, described (`describeHooks`). */
    hooks(): string;
    /** Switches the model; null when done, or why not. */
    setModel(id: string): string | null;
    /** Switches the output style; the engine reads it from the next turn. */
    setOutputStyle(style: OutputStyle): void;
    readonly outputStyle: () => string;
    /** Past conversations of this machine, newest first. */
    conversations(): Promise<readonly { readonly id: string; readonly at: number; readonly first: string }[]>;
    /** Continues a past conversation here; null when done, or why not. */
    resume(id: string): Promise<string | null>;
    /** Which helper programs are on the machine, for /doctor. */
    has(program: string): Promise<boolean>;
}

/** What a command line came to. */
export type CommandOutcome =
    /** Answered: print it (it is recorded already). */
    | { readonly kind: "done"; readonly text: string }
    /** Send this to the model as the turn's prompt. */
    | { readonly kind: "prompt"; readonly text: string; readonly model?: string | null }
    | { readonly kind: "exit" };

/** The built-in commands, with what each takes, for /help and the "/" list. */
export const NATIVE_COMMANDS: readonly { readonly name: string; readonly args: string; readonly summary: string }[] = [
    { name: "help", args: "", summary: "Show the commands" },
    { name: "clear", args: "", summary: "Start a new conversation with empty context" },
    { name: "compact", args: "[instructions]", summary: "Summarize the conversation to free context, optionally with a focus" },
    { name: "context", args: "", summary: "Show how full the context window is and what fills it" },
    { name: "cost", args: "", summary: "Show the tokens this session has used" },
    { name: "usage", args: "", summary: "Same as /cost" },
    { name: "model", args: "[model]", summary: "Show or switch the model" },
    { name: "effort", args: "[low|medium|high|xhigh|max|auto|status]", summary: "Show or set the reasoning effort" },
    { name: "permissions", args: "[revoke <tool>|clear]", summary: "Show the permission mode, standing grants and folders" },
    { name: "plan", args: "[description]", summary: "Enter plan mode, optionally starting on a task" },
    { name: "memory", args: "", summary: "Show the instruction files in use" },
    { name: "init", args: "", summary: "Write an AGENTS.md guide for this repository" },
    { name: "review", args: "[target]", summary: "Review the current changes, a branch or a pull request" },
    { name: "security-review", args: "", summary: "Review the branch's changes for security problems" },
    { name: "simplify", args: "[target]", summary: "Clean up the changed code and apply the fixes" },
    { name: "agents", args: "", summary: "List the subagent types" },
    { name: "skills", args: "", summary: "List the skills" },
    { name: "hooks", args: "", summary: "Show the hooks in effect" },
    { name: "mcp", args: "", summary: "Show the MCP servers and their tools" },
    { name: "resume", args: "[conversation]", summary: "List past conversations, or continue one here" },
    { name: "rewind", args: "[n] [code|conversation|both]", summary: "List checkpoints, or go back to one" },
    { name: "add-dir", args: "<path>", summary: "Let the tools work in another folder too" },
    { name: "status", args: "", summary: "Show the session's model, mode, folders and background work" },
    { name: "config", args: "[key=value ...]", summary: "Show or change settings (model, effort, mode, output-style)" },
    { name: "output-style", args: "[style]", summary: "List or switch the output style" },
    { name: "todos", args: "", summary: "Show the task list and the background tasks" },
    { name: "tasks", args: "", summary: "Same as /todos" },
    { name: "export", args: "[filename]", summary: "Export the conversation as plain text" },
    { name: "btw", args: "<question>", summary: "Ask a side question that stays out of the conversation" },
    { name: "doctor", args: "", summary: "Check the session's tools and setup" },
    { name: "exit", args: "", summary: "End the session" }
];

const ALIASES: Readonly<Record<string, string>> = { quit: "exit", bashes: "tasks", checkpoint: "rewind", undo: "rewind", stats: "cost" };

/** A line's command name and what follows it, or null for a prompt. Pure. */
export function parseCommandLine(line: string): { name: string; args: string } | null {
    const found = /^\/([A-Za-z0-9][A-Za-z0-9:._-]*)(?:\s+([\s\S]*))?$/.exec(line.trim());
    if (!found) return null;
    const name = found[1]!.toLowerCase();
    return { name: ALIASES[name] ?? name, args: (found[2] ?? "").trim() };
}

// ---------------------------------------------------------------- custom commands

const COMMAND_NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,99}$/;

/** The folders commands are read from, the project's last so it wins. */
export function commandDirs(home: string, workdir: string): { dir: string; scope: "project" | "user" }[] {
    return [
        { dir: path.join(home, ".claude", "commands"), scope: "user" },
        { dir: path.join(workdir, ".claude", "commands"), scope: "project" }
    ];
}

/** Every command file under `dirs`, two folders deep. Never throws. */
export async function discoverCommands(ws: Workspace, dirs: readonly { dir: string; scope: "project" | "user" }[]): Promise<CustomCommand[]> {
    const found = new Map<string, CustomCommand>();
    const builtIn = new Set(NATIVE_COMMANDS.map((command) => command.name));
    const visit = async (dir: string, prefix: string[], scope: "project" | "user", depth: number): Promise<void> => {
        let entries: Awaited<ReturnType<Workspace["list"]>>;
        try {
            entries = await ws.list(dir);
        } catch {
            return;
        }
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            if (found.size >= 200) return;
            const full = path.join(dir, entry.name);
            if (entry.kind === "directory" && depth < 2) await visit(full, [...prefix, entry.name], scope, depth + 1);
            if (entry.kind !== "file" || !entry.name.endsWith(".md")) continue;
            const name = [...prefix, entry.name.slice(0, -3)].join(":");
            if (!COMMAND_NAME.test(name) || builtIn.has(name)) continue;
            const info = await ws.stat(full).catch(() => null);
            if (!info || info.size > 256 * 1024) continue;
            const text = (await ws.readFile(full).catch(() => null))?.toString("utf8");
            if (text === undefined) continue;
            const { fields, body } = readSkillFile(text);
            const description = (fields.description ?? body.trim().split("\n", 1)[0] ?? "").slice(0, 250);
            found.set(name, {
                name,
                description,
                argumentHint: (fields["argument-hint"] ?? "").slice(0, 100),
                allowedTools: (fields["allowed-tools"] ?? "")
                    .split(/[,\s]+/)
                    .map((tool) => tool.trim())
                    .filter(Boolean),
                model: fields.model?.trim() || null,
                modelInvocable: fields["disable-model-invocation"] !== "true",
                file: full,
                scope
            });
        }
    };
    for (const { dir, scope } of dirs) await visit(dir, [], scope, 0);
    return [...found.values()];
}

/** The commands the model may run through the Skill tool, as skills. */
export function commandsAsSkills(commands: readonly CustomCommand[]): NativeSkill[] {
    return commands
        .filter((command) => command.modelInvocable)
        .map((command) => ({ name: command.name, description: command.description, dir: path.dirname(command.file), file: command.file }));
}

/** `$ARGUMENTS`, `$ARGUMENTS[n]` and `$1`..`$9` filled from what was typed. Pure. */
export function fillArguments(body: string, args: string): string {
    const words = args.match(/"[^"]*"|'[^']*'|\S+/g)?.map((word) => word.replace(/^(["'])(.*)\1$/, "$2")) ?? [];
    let used = false;
    const out = body
        .replace(/\$ARGUMENTS\[(\d+)\]/g, (_, index: string) => {
            used = true;
            return words[Number(index)] ?? "";
        })
        .replace(/\$ARGUMENTS/g, () => {
            used = true;
            return args;
        })
        .replace(/\$([1-9])/g, (_, index: string) => {
            used = true;
            return words[Number(index) - 1] ?? "";
        });
    return used || !args ? out : `${out.trimEnd()}\n\nARGUMENTS: ${args}`;
}

/** A custom command's prompt, with its arguments, files and shell lines filled. */
export async function expandCommand(command: CustomCommand, args: string, ws: Workspace, state: NativeSession["state"]): Promise<string> {
    const text = (await ws.readFile(command.file)).toString("utf8");
    let body = fillArguments(readSkillFile(text).body, args);
    const mayRun = command.allowedTools.some((tool) => tool === "Bash" || tool.startsWith("Bash("));
    if (mayRun) {
        const lines = [...body.matchAll(/!`([^`\n]+)`/g)].slice(0, 10);
        for (const match of lines) {
            const ran = await ws.exec(["/bin/sh", "-c", match[1]!], { cwd: state.cwd, timeoutMs: 30_000 });
            const output = `${ran.stdout}${ran.stderr}`.trim().slice(0, 20_000);
            body = body.replace(match[0], output || "(no output)");
        }
    }
    const files = [...body.matchAll(/(?:^|\s)@([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)/g)].slice(0, 10);
    for (const match of files) {
        const where = await confineIn(ws, state, match[1]!, "read");
        if ("error" in where) continue;
        const content = await ws.readFile(where.path).catch(() => null);
        if (!content) continue;
        body = `${body}\n\n<file path="${where.path}">\n${content.toString("utf8").slice(0, 50_000)}\n</file>`;
    }
    return body.trim();
}

// ---------------------------------------------------------------- built-in prompts

export const INIT_PROMPT = [
    "Please analyze this codebase and create an AGENTS.md file in the repository root, which will be given to future coding agent sessions working in this repository.",
    "",
    "What to add:",
    "1. The commands that will be commonly used: how to build, lint, and run the tests, including how to run a single test.",
    "2. The high-level architecture and structure, so that future sessions can be productive quickly: the big picture that takes reading several files to understand.",
    "",
    "Usage notes:",
    "- If there is already an AGENTS.md or CLAUDE.md, suggest improvements to it instead of starting over, and keep what is still right.",
    "- Do not repeat yourself, and do not include obvious instructions like \"write unit tests for new code\" or \"never include secrets\".",
    "- Avoid listing every component or file that can be found easily.",
    "- Do not make up information unless it is backed by files you read.",
    "- Include the important parts of Cursor rules (.cursor/rules/ or .cursorrules), Copilot rules (.github/copilot-instructions.md) and the README if they exist.",
    "- Start the file with a one-line title and keep it concise."
].join("\n");

export function reviewPrompt(target: string): string {
    return [
        `Review ${target ? `this: ${target}` : "the current changes: the working tree's diff against HEAD, and if it is clean, the current branch against its base branch"}.`,
        "",
        "1. Find what to review with git (status, diff, log) or, for a pull request number or URL, with gh pr view and gh pr diff.",
        "2. Read the changed code and enough of its surroundings to judge it.",
        "3. Report real problems first, most serious first: bugs and wrong behavior, broken edge cases, security issues, data loss, races, missing error handling, then tests that are missing for the change, then readability and consistency with the codebase's conventions.",
        "4. For each finding give file:line, what is wrong, a concrete scenario where it fails, and the fix.",
        "Do not pad the review with praise or style nits the codebase does not care about. Do not change files unless asked."
    ].join("\n");
}

export const SECURITY_REVIEW_PROMPT = [
    "Complete a security review of the pending changes on the current branch.",
    "",
    "1. Find the changes: git diff against the merge base with origin's default branch (git merge-base HEAD origin/HEAD), plus uncommitted changes.",
    "2. Look only for security vulnerabilities the changes introduce or expose: injection (SQL, command, template), authentication and authorization flaws, path traversal, SSRF, unsafe deserialization, secrets in code, cryptography misuse, XSS and CSRF, insecure defaults, missing input validation at trust boundaries, and data exposure in logs or responses.",
    "3. For each finding: severity (high, medium, low), file:line, the vulnerable data flow from its source to the sink, an exploit scenario, and the fix.",
    "4. Leave out theoretical issues with no path to exploitation, denial of service by resource use, and findings in tests or code the changes did not touch. If nothing is found, say so plainly.",
    "Do not change files."
].join("\n");

export function simplifyPrompt(target: string): string {
    return [
        `Review ${target || "the code changed on this branch and in the working tree"} for simplification, then apply the fixes.`,
        "Look for: code that duplicates what the codebase already has (reuse it), needless abstraction or indirection, dead code, over-long functions that read better split, inefficient loops or repeated work, and names that do not say what they hold.",
        "Change behavior nowhere: every change must keep what the code does. Run the project's checks after the changes, and report what you simplified and why."
    ].join("\n");
}

// ---------------------------------------------------------------- answering

function count(n: number): string {
    return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}k` : String(n);
}

function helpText(host: CommandHost): string {
    const width = Math.max(...NATIVE_COMMANDS.map((command) => command.name.length + command.args.length));
    const builtIn = NATIVE_COMMANDS.map((command) => `/${`${command.name} ${command.args}`.trim().padEnd(width + 1)}  ${command.summary}`);
    const custom = host.commands.map((command) => `/${command.name}${command.argumentHint ? ` ${command.argumentHint}` : ""}  ${command.description} (${command.scope})`);
    const skills = host.skills.map((skill) => `/${skill.name}  ${skill.description} (skill)`);
    return [
        "Commands:",
        ...builtIn,
        ...(custom.length ? ["", "Custom commands:", ...custom] : []),
        ...(skills.length ? ["", "Skills:", ...skills] : [])
    ].join("\n");
}

function contextText(host: CommandHost): string {
    const { session } = host;
    const tools = session.allTools();
    const toolChars = tools.reduce((sum, entry) => sum + entry.name.length + entry.description.length + 200, 0);
    const memoryChars = host.memory.reduce((sum, rule) => sum + rule.text.length, 0);
    const messageChars = JSON.stringify(session.history()).length;
    const tokens = (chars: number) => Math.round(chars / 4);
    const used = session.usage.lastInputTokens;
    const window = session.contextLimit();
    const share = window && used ? ` (${Math.round((used / window) * 100)}% of ${count(window)})` : window ? ` of ${count(window)}` : "";
    return [
        `Context: ${used ? `${count(used)} tokens at the last step` : "no model call yet"}${share}`,
        `- Tools: ${tools.length}, about ${count(tokens(toolChars))} tokens`,
        `- Instruction files: ${host.memory.length}, about ${count(tokens(memoryChars))} tokens`,
        `- Messages: ${session.history().length}, about ${count(tokens(messageChars))} tokens`,
        window ? `Compacts automatically at ${Math.round(0.85 * 100)}% of the window; /compact [focus] does it now.` : "Compacts automatically when the conversation grows large; /compact [focus] does it now."
    ].join("\n");
}

function costText(session: NativeSession): string {
    const usage = session.usage;
    return [
        `Model calls: ${usage.steps}`,
        `Input tokens: ${count(usage.inputTokens)}${usage.cachedInputTokens ? ` (${count(usage.cachedInputTokens)} read from the cache)` : ""}`,
        `Output tokens: ${count(usage.outputTokens)}${usage.reasoningTokens ? ` (${count(usage.reasoningTokens)} reasoning)` : ""}`,
        "Spend is charged to your Polar usage; Polar's usage page has the cost."
    ].join("\n");
}

function tasksText(session: NativeSession): string {
    const state = session.state;
    const todos = state.todos.map((todo) => `- [${todo.status === "completed" ? "x" : todo.status === "in_progress" ? "~" : " "}] ${todo.content}`);
    const shells = [...state.shells].map(([id, job]) => `- ${id} ${job.process.running() ? "running" : `exited (${job.process.exitCode()})`}: ${job.description ?? job.command.slice(0, 120)}`);
    const monitors = [...state.monitors].map(([id, job]) => `- ${id} ${job.ended ? "ended" : "watching"}: ${job.description}`);
    const agents = [...state.agents.values()].map((job) => `- ${job.id} ${job.running ? "running" : "done"}: ${job.description} (${job.type})`);
    const crons = [...state.crons.values()].map((job) => `- ${job.id} "${job.cron}": ${job.prompt.slice(0, 120)}`);
    return [
        "Task list:",
        ...(todos.length ? todos : ["(empty)"]),
        "",
        "Background tasks:",
        ...([...shells, ...monitors, ...agents].length ? [...shells, ...monitors, ...agents] : ["(none)"]),
        ...(crons.length ? ["", "Scheduled prompts:", ...crons] : [])
    ].join("\n");
}

function statusText(host: CommandHost): string {
    const { session } = host;
    const state = session.state;
    return [
        `Session: ${host.conversationId}`,
        `Model: ${session.currentModel()}`,
        `Effort: ${session.currentEffort ?? "the model's default"}`,
        `Permission mode: ${state.mode}`,
        `Output style: ${host.outputStyle()}`,
        `Working directory: ${state.cwd}`,
        state.dirs.length ? `Additional directories: ${state.dirs.join(", ")}` : "",
        state.worktree ? `Worktree: ${state.worktree.path} (branch ${state.worktree.branch})` : "",
        `MCP servers: ${host.mcpServers.length ? host.mcpServers.map((server) => server.name).join(", ") : "none"}`,
        `Instruction files: ${host.memory.length ? host.memory.map((rule) => rule.file).join(", ") : "none"}`,
        `Background: ${[...state.shells.values()].filter((job) => job.process.running()).length} commands, ${[...state.monitors.values()].filter((job) => !job.ended).length} watches, ${[...state.agents.values()].filter((job) => job.running).length} agents`,
        `Transcript: ${host.transcriptPath}`
    ]
        .filter(Boolean)
        .join("\n");
}

async function doctorText(host: CommandHost): Promise<string> {
    const programs = ["git", "rg", "gh", "node", "python3", "pdftoppm"] as const;
    const why: Record<(typeof programs)[number], string> = {
        git: "version control",
        rg: "fast Grep (a slower built-in search is used without it)",
        gh: "pull requests and issues",
        node: "JavaScript tooling",
        python3: "scripts that read binary formats",
        pdftoppm: "Read of PDF pages (poppler-utils)"
    };
    const found = await Promise.all(programs.map(async (program) => [program, await host.has(program).catch(() => false)] as const));
    const lines = found.map(([program, ok]) => `${ok ? "ok     " : "missing"} ${program}: ${why[program]}`);
    const state = host.session.state;
    const writable = await host.ws.stat(host.ws.root);
    return [
        "Tools on this machine:",
        ...lines,
        "",
        `Workspace: ${host.ws.root} ${writable?.kind === "directory" ? "(ok)" : "(missing!)"}`,
        `Model: ${host.session.currentModel()}`,
        `Instruction files: ${host.memory.length}; skills: ${host.skills.length}; custom commands: ${host.commands.length}; subagent types: ${BUILT_IN_TYPES.length + state.subagentTypes.length}`,
        `MCP servers connected: ${host.mcpServers.length ? host.mcpServers.map((server) => `${server.name} (${server.tools} tools)`).join(", ") : "none"}`,
        `Hooks: ${host.hooks().split("\n").filter((line) => line.includes(":")).length}`
    ].join("\n");
}

async function setConfig(host: CommandHost, pairs: string): Promise<string> {
    const out: string[] = [];
    for (const pair of pairs.split(/\s+/).filter(Boolean)) {
        const [rawKey, ...rest] = pair.split("=");
        const key = (rawKey ?? "").toLowerCase();
        const value = rest.join("=").trim();
        if (!value) {
            out.push(`${pair}: give a value as key=value.`);
            continue;
        }
        if (key === "model") out.push(host.setModel(value) ?? `model = ${value}`);
        else if (key === "effort") {
            const level = value === "auto" ? null : readEffort(value);
            if (value !== "auto" && !level) out.push(`effort: one of ${EFFORT_LEVELS.join(", ")} or auto.`);
            else {
                host.session.setEffort(level);
                out.push(`effort = ${level ?? "auto"}`);
            }
        } else if (key === "mode" || key === "permission-mode" || key === "permissionmode") {
            if (!(PERMISSION_MODES as readonly string[]).includes(value)) out.push(`mode: one of ${PERMISSION_MODES.join(", ")}.`);
            else {
                host.session.setMode(value as PermissionMode);
                out.push(`mode = ${value}`);
            }
        } else if (key === "output-style" || key === "outputstyle") {
            const style = host.outputStyles.find((entry) => entry.name.toLowerCase() === value.toLowerCase());
            if (!style) out.push(`output-style: one of ${host.outputStyles.map((entry) => entry.name).join(", ")}.`);
            else {
                host.setOutputStyle(style);
                out.push(`output-style = ${style.name}`);
            }
        } else out.push(`${key}: not a setting here. Settings: model, effort, mode, output-style.`);
    }
    return out.join("\n");
}

/**
 * Runs `line` if it is a command, or answers null for a prompt (a line that
 * does not start with "/", or names no command or skill). Records what it
 * answered in the transcript.
 */
export async function runCommand(line: string, host: CommandHost, signal: AbortSignal): Promise<CommandOutcome | null> {
    const parsed = parseCommandLine(line);
    if (!parsed) return null;
    const { name, args } = parsed;
    const { session } = host;
    const done = (text: string): CommandOutcome => {
        session.recordCommand(name, args, text);
        return { kind: "done", text };
    };
    const prompt = (text: string, model?: string | null): CommandOutcome => ({ kind: "prompt", text, ...(model ? { model } : {}) });
    switch (name) {
        case "help":
            return done(helpText(host));
        case "exit":
            session.recordCommand(name, args, "");
            return { kind: "exit" };
        case "clear":
            session.recordCommand(name, args, "");
            session.clear();
            return { kind: "done", text: "(new conversation)" };
        case "compact": {
            session.setCompactInstructions(args);
            await session.compact(signal, "manual", args);
            return done(`Compacted the conversation${args ? `, focused on: ${args}` : ""}.`);
        }
        case "context":
            return done(contextText(host));
        case "cost":
        case "usage":
            return done(costText(session));
        case "model": {
            if (!args) return done(`Model: ${session.currentModel()}. Switch with /model <model id>.`);
            const failed = host.setModel(args);
            return done(failed ?? `Model set to ${args}.`);
        }
        case "effort": {
            if (!args || args === "status") return done(`Effort: ${session.currentEffort ?? "auto (the model's default)"}. Levels: ${EFFORT_LEVELS.join(", ")}, auto.`);
            if (args === "auto") {
                session.setEffort(null);
                return done("Effort set to auto: the model's default.");
            }
            const level = readEffort(args);
            if (!level) return done(`"${args}" is not an effort level. Use one of ${EFFORT_LEVELS.join(", ")}, or auto.`);
            session.setEffort(level);
            return done(`Effort set to ${level}.`);
        }
        case "permissions": {
            const [verb, tool] = args.split(/\s+/);
            if (verb === "clear") return done(`Removed ${session.revoke(null)} standing grants.`);
            if (verb === "revoke" && tool) return done(session.revoke(tool) ? `Removed the grant for ${tool}.` : `There was no grant for ${tool}.`);
            const grants = session.grants();
            return done(
                [
                    `Permission mode: ${session.state.mode}`,
                    `Always allowed this session: ${grants.length ? grants.join(", ") : "nothing yet"}`,
                    `Folders: ${[host.ws.root, ...session.state.dirs].join(", ")}`,
                    "Remove a grant with /permissions revoke <tool>, or all of them with /permissions clear."
                ].join("\n")
            );
        }
        case "plan": {
            session.setMode("plan");
            if (!args) return done("Plan mode is on: nothing will be changed until a plan is approved.");
            session.recordCommand(name, args, "Plan mode is on.");
            return prompt(args);
        }
        case "memory": {
            const loaded = [...session.state.memoryLoaded].filter((file) => !host.memory.some((rule) => rule.path === file));
            return done(
                [
                    "Instruction files in use:",
                    ...(host.memory.length ? host.memory.map((rule) => `- ${rule.file} (${rule.path}, ${count(rule.text.length)} characters)`) : ["(none)"]),
                    ...(loaded.length ? ["", "Read since, for the folders worked in:", ...loaded.map((file) => `- ${file}`)] : []),
                    ...(session.state.pathRules.length ? ["", "Path-scoped rules:", ...session.state.pathRules.map((rule) => `- ${rule.file}: ${rule.globs.join(", ")}`)] : []),
                    "",
                    "Edit AGENTS.md or CLAUDE.md in the repository to change them; they are read when a session starts."
                ].join("\n")
            );
        }
        case "init":
            session.recordCommand(name, args, "");
            return prompt(INIT_PROMPT);
        case "review":
            session.recordCommand(name, args, "");
            return prompt(reviewPrompt(args));
        case "security-review":
            session.recordCommand(name, args, "");
            return prompt(SECURITY_REVIEW_PROMPT);
        case "simplify":
            session.recordCommand(name, args, "");
            return prompt(simplifyPrompt(args));
        case "agents":
            return done(
                [
                    "Subagent types:",
                    ...[...BUILT_IN_TYPES, ...session.state.subagentTypes].map((type) => `- ${type.name} (${type.source}): ${type.description.slice(0, 200)}`),
                    "",
                    "Add your own as Markdown files in .claude/agents/ (frontmatter name, description, tools, model)."
                ].join("\n")
            );
        case "skills":
            return done(host.skills.length ? host.skills.map((skill) => `- ${skill.name}: ${skill.description}`).join("\n") : "No skills in this session.");
        case "hooks":
            return done(host.hooks());
        case "mcp":
            return done(host.mcpServers.length ? host.mcpServers.map((server) => `- ${server.name}: connected, ${server.tools} tools`).join("\n") : "No MCP servers are connected to this session.");
        case "resume": {
            if (args) return done((await host.resume(args)) ?? `Continued the conversation ${args} here.`);
            const past = await host.conversations();
            if (past.length === 0) return done("No past conversations on this machine.");
            return done(
                ["Past conversations, newest first (continue one with /resume <id>):", ...past.slice(0, 20).map((entry) => `- ${entry.id}  ${new Date(entry.at).toISOString().slice(0, 16).replace("T", " ")}  ${entry.first.slice(0, 80)}`)].join("\n")
            );
        }
        case "rewind": {
            const points = session.rewindPoints();
            if (!args) {
                if (points.length === 0) return done("No checkpoints yet: one is made at each prompt.");
                return done(
                    [
                        "Checkpoints (rewind with /rewind <n> [code|conversation|both]; both is the default):",
                        ...points.map((point) => `${point.index + 1}. ${new Date(point.at).toISOString().slice(11, 16)} ${point.prompt.replace(/\s+/g, " ").slice(0, 80)}${point.files ? ` (${point.files} files changed)` : ""}`),
                        "",
                        "Changes made by shell commands are not undone."
                    ].join("\n")
                );
            }
            const [rawIndex = "", rawWhat] = args.split(/\s+/);
            // A thread's Rewind names the turn by its prompt (`code-rewind.ts`).
            const index = isRewindRef(rawIndex)
                ? (findRewindPoint(points.map((point) => point.prompt), rawIndex) ?? -1)
                : Number(rawIndex) - 1;
            if (!Number.isInteger(index) || !points[index])
                return done(
                    isRewindRef(rawIndex)
                        ? "That turn is no longer among this conversation's checkpoints, so nothing was changed. /rewind lists the ones it has."
                        : `There is no checkpoint ${rawIndex}. /rewind lists them.`
                );
            const what = (rawWhat ?? "both").toLowerCase();
            if (!["code", "conversation", "both"].includes(what)) return done("Say what to rewind: code, conversation or both.");
            const result = await session.rewind(index, { code: what !== "conversation", conversation: what !== "code" });
            return done(
                [
                    `Rewound ${what === "both" ? "the code and the conversation" : `the ${what}`} to before: ${points[index]!.prompt.slice(0, 80)}`,
                    result.restored.length ? `Restored: ${result.restored.join(", ")}` : what !== "conversation" ? "No file had been changed by Write, Edit or NotebookEdit since then." : "",
                    result.failed.length ? `Could not restore: ${result.failed.join(", ")}` : ""
                ]
                    .filter(Boolean)
                    .join("\n")
            );
        }
        case "add-dir": {
            if (!args) return done("Give the folder: /add-dir <path>.");
            const dir = path.resolve(session.state.cwd, args.replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
            const info = await host.ws.stat(dir);
            if (info?.kind !== "directory") return done(`${dir} is not a folder.`);
            if (dir === path.parse(dir).root) return done("The whole filesystem cannot be added; add a project folder.");
            if (!session.state.dirs.includes(dir)) session.state.dirs.push(dir);
            return done(`Added ${dir}: the tools can work there too for this session.`);
        }
        case "status":
            return done(statusText(host));
        case "config":
            return done(
                args
                    ? await setConfig(host, args)
                    : [
                          `model = ${session.currentModel()}`,
                          `effort = ${session.currentEffort ?? "auto"}`,
                          `mode = ${session.state.mode}`,
                          `output-style = ${host.outputStyle()}`,
                          "",
                          "Change one with /config key=value."
                      ].join("\n")
            );
        case "output-style": {
            if (!args) return done([`Output style: ${host.outputStyle()}`, ...host.outputStyles.map((style) => `- ${style.name}: ${style.description}`)].join("\n"));
            const style = host.outputStyles.find((entry) => entry.name.toLowerCase() === args.toLowerCase());
            if (!style) return done(`No output style named ${args}. The styles: ${host.outputStyles.map((entry) => entry.name).join(", ")}.`);
            host.setOutputStyle(style);
            return done(`Output style set to ${style.name}.`);
        }
        case "todos":
        case "tasks":
            return done(tasksText(session));
        case "export": {
            const text = conversationText(session.history());
            if (!args) return done(text || "The conversation is empty.");
            const where = await confineIn(host.ws, session.state, args, "write");
            if ("error" in where) return done(where.error);
            if (await host.ws.stat(where.path)) return done(`${where.path} already exists; give a new file name.`);
            await host.ws.writeFile(where.path, `${text}\n`);
            return done(`Exported the conversation to ${where.path}.`);
        }
        case "btw": {
            if (!args) return done("Ask the side question after the command: /btw <question>.");
            return done(await session.btw(args, signal));
        }
        case "doctor":
            return done(await doctorText(host));
        default: {
            const custom = host.commands.find((command) => command.name.toLowerCase() === name);
            if (custom) {
                session.recordCommand(name, args, "");
                return prompt(await expandCommand(custom, args, host.ws, session.state), custom.model);
            }
            const skill = host.skills.find((entry) => entry.name.toLowerCase() === name);
            if (skill) {
                session.recordCommand(name, args, "");
                return prompt(`Load the skill "${skill.name}" with the Skill tool and follow it.${args ? ` Arguments: ${args}` : ""}`);
            }
            return null;
        }
    }
}

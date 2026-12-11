/**
 * `polaris-agent`: the process a native session runs, started by the session
 * boot (`launch.sh`, in tmux) or the runner exactly like a coding CLI.
 *
 * Two ways to run, matching the CLIs the session machinery already drives:
 *
 * - `-p`: one turn. The prompt is standard input, the answer is printed, the
 *   process exits. The runner runs every queued prompt this way, resuming the
 *   conversation its hooks last named (`--resume <id>`).
 * - interactive: each line typed (or pasted, bracketed) is a prompt, or one
 *   of Claude Code's slash commands, which the agent answers itself
 *   (`commands.ts`). While no turn runs, what background work reported and
 *   the prompts CronCreate scheduled run as turns of their own.
 *
 * Ctrl-C interrupts the turn in progress; a second one while idle exits.
 * - `acp`: an Agent Client Protocol agent an editor runs (`acp-agent.ts`).
 *
 * Flags: `--resume <id>`, `--fork-session` (continue a copy of the resumed
 * conversation under a new id), `--permission-mode <mode>`, `--model <id>`,
 * `--effort <level>`, `--add-dir <path>` (repeatable), and the Claude Code
 * flags a session's launch line carries (`--dangerously-skip-permissions`,
 * `--allow-dangerously-skip-permissions`, `--append-system-prompt <text>`).
 * With `-p`: the prompt as an argument instead of on standard input, and
 * `--output-format text|json|stream-json` as `claude -p` takes it
 * (`headless.ts`); `--verbose` is accepted so a Claude Code command line runs
 * unchanged.
 *
 * Server-free: no Polaris server import, so esbuild bundles it into one file
 * (`scripts/build-native-agent.mjs`).
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import * as readline from "node:readline";
import { discoverAllRules } from "@/lib/polar/native/rules";
import { fileCheckpointStore } from "@/lib/polar/native/checkpoint-store";
import { commandDirs, commandsAsSkills, discoverCommands, OUTPUT_STYLES, runCommand, type CommandHost, type OutputStyle } from "@/lib/polar/native/commands";
import { discoverSubagentTypes, subagentDirs } from "@/lib/polar/native/agent-tool";
import { readSkillFile, HOME_SKILL_DIRS } from "@/lib/polar/native/skills";
import { dueCrons } from "@/lib/polar/native/cron";
import { EFFORT_LEVELS, type EffortLevel } from "@/lib/polar/native/model-wire";
import { CONVERSATION_ID, replayTranscript } from "@/lib/polar/native/resume";
import { PERMISSION_MODES, type PermissionMode } from "@/lib/polar/native/tools";
import { runAcp } from "@/lib/polar/native/acp-agent";
import { fetchCustomTools } from "@/lib/polar/native/custom-tools";
import { generateText } from "ai";
import { nodeWorkspace } from "@/lib/polar/native/workspace";
import { PROMPT_HOOK_SYSTEM } from "@/lib/polar/user-hooks/runner";
import { describeHooks, fetchUserHookSources, repoHookSources, sandboxUserHooks } from "@/lib/polar/native/user-hooks";
import { discoverSkills, skillDirs, skillTool } from "@/lib/polar/native/skills";
import { connectMcpServers, mcpNativeTools } from "@/lib/polar/native/mcp-client";
import { launchModel, launchSession, readLaunchEnv, sessionRoutes, transcriptDir, transcriptPathOf, type LaunchConfig } from "@/lib/polar/native/launch";
import { NATIVE_TOOLS, stopAllBackground, toolsFor } from "@/lib/polar/native/tools";
import { initMessage, OUTPUT_FORMATS, resultMessage, transcriptMessage, type OutputFormat } from "@/lib/polar/native/headless";
import { memorySyncRunner, memorySyncScriptIn } from "@/lib/polar/native/memory-sync";

/** The command line, parsed; anything unknown is refused by name. */
export interface AgentArgs {
    readonly oneTurn: boolean;
    readonly resume: string | null;
    readonly fork: boolean;
    readonly mode: PermissionMode | null;
    readonly model: string | null;
    readonly outputFormat: OutputFormat;
    /** The prompt given as an argument to `-p`; null reads standard input. */
    readonly prompt: string | null;
    readonly effort: EffortLevel | null;
    readonly addDirs: readonly string[];
    /** What the session tells the agent about its machine, or null. */
    readonly appendSystemPrompt: string | null;
}

/** The longest `--append-system-prompt` taken. */
const APPEND_MAX_CHARS = 20_000;

export function parseArgs(argv: readonly string[]): AgentArgs | { error: string } {
    let oneTurn = false;
    let resume: string | null = null;
    let fork = false;
    let mode: PermissionMode | null = null;
    let model: string | null = null;
    let outputFormat: OutputFormat = "text";
    let prompt: string | null = null;
    let effort: EffortLevel | null = null;
    let bypass = false;
    let appendSystemPrompt: string | null = null;
    const addDirs: string[] = [];
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index] as string;
        const value = () => argv[++index] ?? "";
        if (arg === "-p" || arg === "--print") oneTurn = true;
        else if (arg === "--fork-session") fork = true;
        else if (arg === "--resume") {
            resume = value();
            // An id, or (for a fork) the path of the parent's transcript.
            if (!CONVERSATION_ID.test(resume) && !/^\/[A-Za-z0-9_./-]+\.jsonl$/.test(resume)) {
                return { error: "that is not a conversation polaris-agent can reopen" };
            }
        } else if (arg === "--permission-mode") {
            const given = value();
            if (!(PERMISSION_MODES as readonly string[]).includes(given)) return { error: `unknown permission mode: ${given}` };
            mode = given as PermissionMode;
        } else if (arg === "--model") {
            model = value().trim();
            if (!/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/.test(model)) return { error: "that is not a model id" };
        } else if (arg === "--output-format") {
            const given = value();
            if (!(OUTPUT_FORMATS as readonly string[]).includes(given)) return { error: `unknown output format: ${given}` };
            outputFormat = given as OutputFormat;
        } else if (arg === "--effort") {
            const given = value();
            if (!(EFFORT_LEVELS as readonly string[]).includes(given)) return { error: `unknown effort level: ${given}` };
            effort = given as EffortLevel;
        } else if (arg === "--add-dir") {
            const given = value();
            if (!given || !path.isAbsolute(given)) return { error: "--add-dir needs an absolute folder" };
            addDirs.push(path.resolve(given));
        } else if (arg === "--dangerously-skip-permissions") {
            // Claude Code's spelling of `--permission-mode bypassPermissions`;
            // an explicit mode on the same line wins.
            bypass = true;
        } else if (arg === "--allow-dangerously-skip-permissions") {
            // Lets a mode change reach bypass later; every mode is reachable here.
        } else if (arg === "--append-system-prompt") {
            const given = value().trim();
            if (!given || given.length > APPEND_MAX_CHARS) return { error: "--append-system-prompt needs a text" };
            appendSystemPrompt = given;
        } else if (arg === "--verbose") {
            // Claude Code asks for it beside stream-json; every line is printed here anyway.
        } else if (!arg.startsWith("-") && prompt === null) prompt = arg;
        else return { error: `unknown argument: ${arg}` };
    }
    if (prompt !== null && !oneTurn) return { error: "a prompt on the command line needs -p" };
    if (outputFormat !== "text" && !oneTurn) return { error: "--output-format needs -p" };
    if (mode === null && bypass) mode = "bypassPermissions";
    return { oneTurn, resume, fork, mode, model, outputFormat, prompt, effort, addDirs, appendSystemPrompt };
}

/** The file a resume reads, and the conversation id the run continues as. */
export function conversationOf(config: LaunchConfig, args: Pick<AgentArgs, "resume" | "fork">): { id: string; from: string | null } {
    if (!args.resume) return { id: randomUUID(), from: null };
    const from = args.resume.startsWith("/") ? args.resume : transcriptPathOf(config, args.resume);
    if (args.fork || args.resume.startsWith("/")) return { id: randomUUID(), from };
    return { id: args.resume, from };
}

/** The session's state folder as an absolute path, or null. A host
 *  session's folder may still read `$HOME/...`. */
export function stateDirOf(stateDir: string | undefined, home: string): string | null {
    if (!stateDir) return null;
    const dir = stateDir.startsWith("$HOME/") ? path.join(home, stateDir.slice("$HOME/".length)) : stateDir;
    return path.isAbsolute(dir) ? dir : null;
}

/** The most of one steered message read; the dashboard caps a prompt lower. */
const STEER_FILE_MOST = 256 * 1024;

/**
 * The messages Polaris handed into the running turn (`steerPromptCommand`):
 * every finished file in `<state>/steer`, oldest first, read and removed, as
 * one text; null when none waits. Files still being written start with a dot
 * and are left for the next read.
 */
export function readSteerFolder(dir: string | null): string | null {
    if (!dir) return null;
    let names: string[];
    try {
        names = fs.readdirSync(dir).filter((name) => !name.startsWith(".")).sort();
    } catch {
        return null;
    }
    const said: string[] = [];
    for (const name of names) {
        const file = path.join(dir, name);
        try {
            const size = fs.statSync(file).size;
            const text = size <= STEER_FILE_MOST ? fs.readFileSync(file, "utf8").trim() : "";
            fs.rmSync(file, { force: true });
            if (text) said.push(text);
        } catch {
            // Gone or unreadable: nothing to hand on.
        }
    }
    return said.length ? said.join("\n\n") : null;
}

/** The session's `mcp.json`, where the boot wrote it, or null. */
export function mcpConfigPath(stateDir: string | undefined, home: string): string | null {
    const dir = stateDirOf(stateDir, home);
    return dir ? path.join(dir, "mcp.json") : null;
}

/** How the session's own words about its machine are headed in the prompt. */
const SESSION_NOTES = "this Polaris session";

/**
 * The conversation's id, where a CLI's hook script keeps it
 * (`<state>/agent-session-id`): the session's runner resumes it on its next
 * turn and a restarted machine reopens it. A CLI writes it from every hook;
 * this agent posts its hooks itself, so it writes it once it knows the id.
 * Best effort: a folder that is not there is a session that keeps nothing.
 */
export function rememberConversation(stateDir: string | undefined, home: string, id: string): void {
    const file = mcpConfigPath(stateDir, home);
    if (!file || !CONVERSATION_ID.test(id)) return;
    try {
        fs.writeFileSync(path.join(path.dirname(file), "agent-session-id"), id);
    } catch {
        // No state folder here: nothing to reopen from.
    }
}

/** Strips the bracketed-paste markers a terminal wraps pasted text in. */
export function pasteState(line: string, inPaste: boolean): { text: string; inPaste: boolean } {
    let state = inPaste;
    if (line.includes("\u001b[200~")) state = true;
    if (line.includes("\u001b[201~")) state = false;
    return { text: line.replace(/\u001b\[20[01]~/g, ""), inPaste: state };
}

async function main(): Promise<number> {
    // `polaris-agent acp`: an editor's agent over standard input and output.
    if (process.argv[2] === "acp" && process.argv.length === 3) return runAcp(process.env);
    const args = parseArgs(process.argv.slice(2));
    if ("error" in args) {
        process.stderr.write(`polaris-agent: ${args.error}\n`);
        return 2;
    }
    const read = readLaunchEnv(process.env);
    if ("invalid" in read) {
        process.stderr.write(`polaris-agent: missing or malformed: ${read.invalid.join(", ")}\n`);
        return 2;
    }
    let config: LaunchConfig = args.model ? { ...read.config, POLARIS_MODEL: args.model } : read.config;
    const customTools = await fetchCustomTools(sessionRoutes(config).tools, config.POLARIS_SESSION_TOKEN);
    // The person's hooks and the checkout's own, run only in this sandbox.
    const ws = nodeWorkspace(config.POLARIS_WORKDIR);
    const hookSources = [
        ...(await fetchUserHookSources(sessionRoutes(config).hooks, config.POLARIS_SESSION_TOKEN)),
        ...(await repoHookSources(ws))
    ];
    const userHooks = sandboxUserHooks({
        ws,
        sources: hookSources,
        ask: async (prompt, model, signal) => {
            const chosen = model && !("error" in parseArgs(["--model", model])) ? { ...config, POLARIS_MODEL: model } : config;
            const result = await generateText({
                model: launchModel(chosen),
                system: PROMPT_HOOK_SYSTEM,
                prompt,
                maxRetries: 0,
                abortSignal: signal
            });
            return result.text;
        }
    });
    // The token is this process's own; nothing the agent runs inherits it.
    delete process.env.POLARIS_SESSION_TOKEN;
    const log = (line: string) => process.stderr.write(`polaris-agent: ${line}\n`);
    const home = os.homedir();
    const commands = await discoverCommands(ws, commandDirs(home, config.POLARIS_WORKDIR));
    const skills = await discoverSkills(ws, skillDirs(home, config.POLARIS_WORKDIR));
    // Commands the model may run are skills to it, as in Claude Code.
    const skill = skillTool([...skills, ...commandsAsSkills(commands).filter((entry) => !skills.some((known) => known.name === entry.name))]);
    const subagentTypes = await discoverSubagentTypes(ws, subagentDirs(home, config.POLARIS_WORKDIR));
    const outputStyles = [...OUTPUT_STYLES, ...(await customOutputStyles(ws, [path.join(home, ".claude", "output-styles"), path.join(config.POLARIS_WORKDIR, ".claude", "output-styles")]))];
    const mcp = await connectMcpServers(mcpConfigPath(config.POLARIS_STATE_DIR, home), log);
    if (mcp.length > 0) log(`MCP servers: ${mcp.map((server) => server.name).join(", ")}`);

    const conversation = conversationOf(config, args);
    const transcriptPath = transcriptPathOf(config, conversation.id);
    rememberConversation(config.POLARIS_STATE_DIR, home, conversation.id);
    // Lines of a turn's messages go out only once the init line has.
    let streaming = false;
    fs.mkdirSync(config.POLARIS_TRANSCRIPT ? path.dirname(transcriptPath) : transcriptDir(), { recursive: true });
    let previous = "";
    if (conversation.from) {
        try {
            previous = fs.readFileSync(conversation.from, "utf8");
        } catch {
            previous = "";
        }
        // A fork's file starts as a copy of its parent's, so its history reads whole.
        if (conversation.from !== transcriptPath && previous) fs.writeFileSync(transcriptPath, previous);
    }
    const discovered = discoverAllRules({ cwd: config.POLARIS_WORKDIR });
    const rules = discovered.always;
    // The session's terminal is where a person sees which rules were read.
    if (rules.length > 0) process.stderr.write(`polaris-agent: instructions from ${rules.map((rule) => rule.file).join(", ")}\n`);
    let outputStyle: OutputStyle = outputStyles[0]!;
    // The repository's memory goes to Polaris after every turn, as a CLI's
    // hook script sends it (`memory-sync.ts`), where the boot wrote the script.
    const memoryScript = memorySyncScriptIn(stateDirOf(config.POLARIS_STATE_DIR, home));
    const stateDir = stateDirOf(config.POLARIS_STATE_DIR, home);
    // `STEER_DIR` of session-commands.ts, which this bundle does not import.
    const steerDir = stateDir ? path.join(stateDir, "steer") : null;
    const session = launchSession(args.effort ? { ...config, POLARIS_EFFORT: args.effort } : config, {
        steerInbox: () => readSteerFolder(steerDir),
        // Beside the transcript, so a `--resume` of the conversation rewinds
        // turns an earlier process ran.
        checkpointStore: fileCheckpointStore(`${transcriptPath.replace(/\.jsonl$/, "")}.checkpoints`),
        writeTranscript: (line) => {
            fs.appendFileSync(transcriptPath, `${line}\n`);
            const message = streaming ? transcriptMessage(line, conversation.id) : null;
            if (message) process.stdout.write(`${JSON.stringify(message)}\n`);
        },
        memory: [
            ...rules.map(({ file, text, path: where }) => ({ file, text, path: where })),
            ...(args.appendSystemPrompt ? [{ file: SESSION_NOTES, text: args.appendSystemPrompt }] : [])
        ],
        conversationId: conversation.id,
        ws,
        customTools: [...customTools, ...mcpNativeTools(mcp), ...(skill ? [skill] : [])],
        userHooks,
        onHookNotice: log,
        subagentTypes,
        pathRules: discovered.scoped,
        // The skills' and commands' own files are read by the model, never written.
        readRoots: [...HOME_SKILL_DIRS.map((dir) => path.join(home, dir)), path.join(home, ".claude", "commands"), path.join(home, ".claude", "agents")],
        unattended: args.oneTurn,
        ...(memoryScript ? { afterTurn: memorySyncRunner(memoryScript) } : {})
    });
    for (const dir of args.addDirs) if (!session.state.dirs.includes(dir)) session.state.dirs.push(dir);
    if (args.mode) session.setMode(args.mode);
    if (previous) session.restore(replayTranscript(previous));
    await session.start(previous ? "resume" : "startup");

    let current: AbortController | null = null;
    let lastInterrupt = 0;
    process.on("SIGINT", () => {
        if (current) {
            current.abort(new Error("interrupted"));
            return;
        }
        if (args.oneTurn || Date.now() - lastInterrupt < 2_000) process.exit(130);
        lastInterrupt = Date.now();
        process.stdout.write("\n(press Ctrl-C again to exit)\n");
    });
    // Background commands and watches never outlive the agent.
    process.on("exit", () => {
        const saved = session.state.outputDir;
        stopAllBackground(session.state);
        // Nothing asynchronous finishes on exit: the saved outputs go now.
        if (saved) fs.rmSync(saved, { recursive: true, force: true });
    });

    const host: CommandHost = {
        session,
        ws,
        conversationId: conversation.id,
        transcriptPath,
        memory: rules,
        skills,
        commands,
        outputStyles,
        mcpServers: mcp.map((server) => ({ name: server.name, tools: server.tools.length })),
        hooks: () => describeHooks(userHooks.sources),
        setModel: (id) => {
            const next = parseArgs(["--model", id]);
            if ("error" in next) return next.error;
            config = { ...config, POLARIS_MODEL: id };
            session.setModel(launchModel(config), id);
            return null;
        },
        setOutputStyle: (style) => {
            outputStyle = style;
            session.setOutputStyle(style);
        },
        outputStyle: () => outputStyle.name,
        conversations: async () => pastConversations(transcriptDir(), conversation.id),
        resume: async (id) => {
            if (!CONVERSATION_ID.test(id)) return "That is not a conversation id; /resume lists them.";
            const file = path.join(transcriptDir(), `${id}.jsonl`);
            let text: string;
            try {
                text = fs.readFileSync(file, "utf8");
            } catch {
                return `No conversation ${id} on this machine.`;
            }
            session.restore(replayTranscript(text));
            return null;
        },
        has: (program) => ws.has(program)
    };

    const structured = args.oneTurn && args.outputFormat !== "text";
    const run = async (prompt: string, internal = false): Promise<boolean> => {
        current = new AbortController();
        const began = Date.now();
        try {
            let text = prompt;
            if (!internal) {
                const outcome = await runCommand(prompt, host, current.signal);
                if (outcome?.kind === "exit") {
                    await session.end("prompt_input_exit");
                    process.exit(0);
                }
                if (outcome?.kind === "done") {
                    if (structured) {
                        const message = resultMessage({ sessionId: conversation.id, durationMs: Date.now() - began, turn: { text: outcome.text, interrupted: false, stepLimit: false, steps: 0 } });
                        process.stdout.write(`${JSON.stringify(message)}\n`);
                    } else process.stdout.write(`${outcome.text}\n`);
                    return true;
                }
                if (outcome?.kind === "prompt") text = outcome.text;
            }
            let result = await session.turn(text, current.signal);
            // A message steered in as the turn was ending is answered now,
            // in a turn of its own, rather than left unread.
            for (let late = session.takeLateSteers(); late && !result.interrupted; late = session.takeLateSteers())
                result = await session.turn(late, current.signal);
            if (structured) {
                const message = resultMessage({ sessionId: conversation.id, durationMs: Date.now() - began, turn: result });
                process.stdout.write(`${JSON.stringify(message)}\n`);
                return message.is_error !== true;
            }
            process.stdout.write(`${result.interrupted ? "[interrupted]" : result.text}\n`);
            return true;
        } catch (error) {
            // A failure is the result, on stdout, as `claude -p` prints one.
            if (structured) {
                const message = resultMessage({ sessionId: conversation.id, durationMs: Date.now() - began, error: (error as Error).message });
                process.stdout.write(`${JSON.stringify(message)}\n`);
            } else process.stdout.write(`polaris-agent: ${(error as Error).message}\n`);
            return false;
        } finally {
            current = null;
        }
    };

    if (args.oneTurn) {
        let prompt = args.prompt?.trim() ?? "";
        if (args.prompt === null) {
            const chunks: Buffer[] = [];
            for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
            prompt = Buffer.concat(chunks).toString("utf8").trim();
        }
        if (!prompt) {
            process.stderr.write("polaris-agent: no prompt on standard input\n");
            return 2;
        }
        if (args.outputFormat === "stream-json") {
            const tools = toolsFor([...NATIVE_TOOLS, ...customTools, ...mcpNativeTools(mcp), ...(skill ? [skill] : [])], ws.platform);
            const init = initMessage({
                sessionId: conversation.id,
                cwd: config.POLARIS_WORKDIR,
                model: config.POLARIS_MODEL,
                tools: tools.map((entry) => entry.name),
                mcpServers: mcp.map((server) => server.name),
                permissionMode: session.state.mode
            });
            process.stdout.write(`${JSON.stringify(init)}\n`);
            streaming = true;
        }
        let succeeded = await run(prompt);
        // As `claude -p`: stay until the background work it started reports.
        const until = Date.now() + 10 * 60_000;
        while (succeeded && session.backgroundRunning() && Date.now() < until) {
            await new Promise((resolve) => setTimeout(resolve, 1_000));
            const note = session.idleNotifications();
            if (note) succeeded = await run(note, true);
        }
        const last = session.idleNotifications();
        if (succeeded && last) succeeded = await run(last, true);
        await session.end("other");
        return succeeded ? 0 : 1;
    }

    if (process.stdout.isTTY) process.stdout.write("\u001b[?2004h");
    const input = readline.createInterface({ input: process.stdin, terminal: false });
    // Typed prompts, and the turns background work and schedules start, one at a time.
    const queue: { text: string; internal: boolean }[] = [];
    let busy = false;
    let closed = false;
    const pump = async () => {
        if (busy) return;
        busy = true;
        while (queue.length > 0) {
            const next = queue.shift()!;
            await run(next.text, next.internal);
            process.stdout.write("> ");
        }
        busy = false;
        if (closed) {
            clearInterval(idle);
            await session.end("other");
            process.exit(0);
        }
    };
    const idle = setInterval(() => {
        if (busy || queue.length > 0) return;
        const note = session.idleNotifications();
        if (note) queue.push({ text: note, internal: true });
        for (const scheduled of dueCrons(session.state)) queue.push({ text: scheduled, internal: false });
        if (queue.length > 0) void pump();
    }, 1_000);
    let buffer: string[] = [];
    let inPaste = false;
    process.stdout.write("> ");
    input.on("line", (raw) => {
        const state = pasteState(raw, inPaste);
        inPaste = state.inPaste;
        buffer.push(state.text);
        if (inPaste) return;
        const prompt = buffer.join("\n").trim();
        buffer = [];
        if (!prompt) {
            if (!busy) process.stdout.write("> ");
            return;
        }
        queue.push({ text: prompt, internal: false });
        void pump();
    });
    await new Promise<void>((resolve) => input.once("close", () => resolve()));
    closed = true;
    if (!busy) {
        clearInterval(idle);
        await session.end("other");
        return 0;
    }
    // The queue's last turn ends the process once it is done.
    await new Promise<never>(() => undefined);
    return 0;
}

/** The custom output styles: Markdown files with name and description. */
async function customOutputStyles(ws: ReturnType<typeof nodeWorkspace>, dirs: readonly string[]): Promise<OutputStyle[]> {
    const out: OutputStyle[] = [];
    for (const dir of dirs) {
        const entries = await ws.list(dir).catch(() => []);
        for (const entry of entries) {
            if (entry.kind !== "file" || !entry.name.endsWith(".md") || out.length >= 50) continue;
            const text = (await ws.readFile(path.join(dir, entry.name)).catch(() => null))?.toString("utf8");
            if (!text) continue;
            const { fields, body } = readSkillFile(text);
            const name = (fields.name ?? entry.name.slice(0, -3)).slice(0, 60);
            if (!body.trim() || OUTPUT_STYLES.some((style) => style.name === name)) continue;
            out.push({ name, description: (fields.description ?? "").slice(0, 200), prompt: body.trim().slice(0, 20_000) });
        }
    }
    return out;
}

/** The conversations kept in `dir`, newest first, without `current`. */
export function pastConversations(dir: string, current: string): { id: string; at: number; first: string }[] {
    let names: string[];
    try {
        names = fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
    } catch {
        return [];
    }
    const rows = names
        .map((name) => {
            const file = path.join(dir, name);
            try {
                return { id: name.slice(0, -6), at: fs.statSync(file).mtimeMs, file };
            } catch {
                return null;
            }
        })
        .filter((row): row is { id: string; at: number; file: string } => row !== null && row.id !== current && CONVERSATION_ID.test(row.id))
        .sort((a, b) => b.at - a.at)
        .slice(0, 50);
    return rows.map((row) => {
        let first = "";
        try {
            const head = fs.readFileSync(row.file, "utf8").slice(0, 64 * 1024);
            for (const line of head.split("\n")) {
                const record = JSON.parse(line) as { type?: string; isLocalCommand?: boolean; message?: { content?: { type?: string; text?: string }[] } };
                const text = record.type === "user" && !record.isLocalCommand ? record.message?.content?.find((block) => block.type === "text")?.text : undefined;
                if (text) {
                    first = text.replace(/\s+/g, " ");
                    break;
                }
            }
        } catch {
            // An unreadable head leaves the summary empty.
        }
        return { id: row.id, at: row.at, first };
    });
}

/** Runs the program and exits with its status; the bundle's entry calls it
 *  (`bin.ts`), so a test importing the helpers above starts nothing. */
export function runAgent(): void {
    main().then(
        (code) => process.exit(code),
        (error: unknown) => {
            process.stderr.write(`polaris-agent: ${(error as Error).message}\n`);
            process.exit(1);
        }
    );
}

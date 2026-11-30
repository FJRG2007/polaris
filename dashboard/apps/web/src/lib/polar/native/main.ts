/**
 * `polaris-agent`: the process a native session runs, started by the session
 * boot (`launch.sh`, in tmux) or the runner exactly like a coding CLI.
 *
 * Two ways to run, matching the CLIs the session machinery already drives:
 *
 * - `-p`: one turn. The prompt is standard input, the answer is printed, the
 *   process exits. The runner runs every queued prompt this way, resuming the
 *   conversation its hooks last named (`--resume <id>`).
 * - interactive: each line typed (or pasted, bracketed) is a prompt;
 *   `/model <id>` switches the model and `/compact` compacts.
 *
 * Ctrl-C interrupts the turn in progress; a second one while idle exits.
 * - `acp`: an Agent Client Protocol agent an editor runs (`acp-agent.ts`).
 *
 * Flags: `--resume <id>`, `--fork-session` (continue a copy of the resumed
 * conversation under a new id), `--permission-mode <mode>`, `--model <id>`.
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
import { discoverRules } from "@/lib/polar/native/rules";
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
import { NATIVE_TOOLS, toolsFor } from "@/lib/polar/native/tools";
import { initMessage, OUTPUT_FORMATS, resultMessage, transcriptMessage, type OutputFormat } from "@/lib/polar/native/headless";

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
}

export function parseArgs(argv: readonly string[]): AgentArgs | { error: string } {
    let oneTurn = false;
    let resume: string | null = null;
    let fork = false;
    let mode: PermissionMode | null = null;
    let model: string | null = null;
    let outputFormat: OutputFormat = "text";
    let prompt: string | null = null;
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
        } else if (arg === "--verbose") {
            // Claude Code asks for it beside stream-json; every line is printed here anyway.
        } else if (!arg.startsWith("-") && prompt === null) prompt = arg;
        else return { error: `unknown argument: ${arg}` };
    }
    if (prompt !== null && !oneTurn) return { error: "a prompt on the command line needs -p" };
    if (outputFormat !== "text" && !oneTurn) return { error: "--output-format needs -p" };
    return { oneTurn, resume, fork, mode, model, outputFormat, prompt };
}

/** The file a resume reads, and the conversation id the run continues as. */
export function conversationOf(config: LaunchConfig, args: Pick<AgentArgs, "resume" | "fork">): { id: string; from: string | null } {
    if (!args.resume) return { id: randomUUID(), from: null };
    const from = args.resume.startsWith("/") ? args.resume : transcriptPathOf(config, args.resume);
    if (args.fork || args.resume.startsWith("/")) return { id: randomUUID(), from };
    return { id: args.resume, from };
}

/** The session's `mcp.json`, where the boot wrote it, or null. A host
 *  session's folder may still read `$HOME/...`. */
export function mcpConfigPath(stateDir: string | undefined, home: string): string | null {
    if (!stateDir) return null;
    const dir = stateDir.startsWith("$HOME/") ? path.join(home, stateDir.slice("$HOME/".length)) : stateDir;
    return path.isAbsolute(dir) ? path.join(dir, "mcp.json") : null;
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
    const skill = skillTool(await discoverSkills(ws, skillDirs(os.homedir(), config.POLARIS_WORKDIR)));
    const mcp = await connectMcpServers(mcpConfigPath(config.POLARIS_STATE_DIR, os.homedir()), log);
    if (mcp.length > 0) log(`MCP servers: ${mcp.map((server) => server.name).join(", ")}`);

    const conversation = conversationOf(config, args);
    const transcriptPath = transcriptPathOf(config, conversation.id);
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
    const rules = discoverRules({ cwd: config.POLARIS_WORKDIR });
    // The session's terminal is where a person sees which rules were read.
    if (rules.length > 0) process.stderr.write(`polaris-agent: instructions from ${rules.map((rule) => rule.file).join(", ")}\n`);
    const session = launchSession(config, {
        writeTranscript: (line) => {
            fs.appendFileSync(transcriptPath, `${line}\n`);
            const message = streaming ? transcriptMessage(line, conversation.id) : null;
            if (message) process.stdout.write(`${JSON.stringify(message)}\n`);
        },
        memory: rules.map(({ file, text }) => ({ file, text })),
        conversationId: conversation.id,
        ws,
        customTools: [...customTools, ...mcpNativeTools(mcp), ...(skill ? [skill] : [])],
        userHooks,
        onHookNotice: log
    });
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

    const structured = args.oneTurn && args.outputFormat !== "text";
    const run = async (prompt: string): Promise<boolean> => {
        current = new AbortController();
        const began = Date.now();
        try {
            const result = await session.turn(prompt, current.signal);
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
        return (await run(prompt)) ? 0 : 1;
    }

    if (process.stdout.isTTY) process.stdout.write("\u001b[?2004h");
    const input = readline.createInterface({ input: process.stdin, terminal: false });
    let buffer: string[] = [];
    let inPaste = false;
    process.stdout.write("> ");
    for await (const raw of input) {
        const state = pasteState(raw, inPaste);
        inPaste = state.inPaste;
        buffer.push(state.text);
        if (inPaste) continue;
        const prompt = buffer.join("\n").trim();
        buffer = [];
        if (!prompt) {
            process.stdout.write("> ");
            continue;
        }
        if (prompt === "/exit") {
            await session.end("prompt_input_exit");
            return 0;
        }
        if (prompt === "/hooks") {
            process.stdout.write(`${describeHooks(userHooks.sources)}\n> `);
            continue;
        }
        if (prompt === "/compact") {
            current = new AbortController();
            await session.compact(current.signal).catch((error: unknown) => process.stdout.write(`${(error as Error).message}\n`));
            current = null;
        } else if (prompt.startsWith("/model ")) {
            const model = prompt.slice("/model ".length).trim();
            const next = parseArgs(["--model", model]);
            if ("error" in next) process.stdout.write(`${next.error}\n`);
            else {
                config = { ...config, POLARIS_MODEL: model };
                session.setModel(launchModel(config), model);
            }
        } else await run(prompt);
        process.stdout.write("> ");
    }
    await session.end("other");
    return 0;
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

/**
 * Where a native session's tools act: the checkout on the session container,
 * or on the person's computer under the runner. The engine never touches the
 * filesystem or spawns a process except through this, so the same tools run
 * in both places and a test drives them against a temporary folder.
 *
 * `nodeWorkspace` is the one implementation: plain `node:fs` and
 * `node:child_process`, with every process started from an argument array and
 * no shell of its own. Only the Bash tool asks for a shell, and it names it.
 *
 * Server-free: no Polaris import, so it bundles into the session process.
 */

import * as path from "node:path";
import * as fs from "node:fs/promises";
import { spawn, type ChildProcess } from "node:child_process";

export interface ExecOptions {
    /** Absolute working directory; the workspace root when absent. */
    readonly cwd?: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
    /** Extra environment on top of the session's own. */
    readonly env?: Readonly<Record<string, string>>;
    /** Text written to standard input, then closed. */
    readonly input?: string;
    /** At the timeout, hand the still-running process back as a background
     *  one (`ExecResult.detached`) instead of killing it. A workspace that
     *  cannot keep it (an editor's terminal) kills it as usual. */
    readonly detachOnTimeout?: boolean;
}

export interface ExecResult {
    readonly stdout: string;
    readonly stderr: string;
    /** Null when the process was killed. */
    readonly code: number | null;
    readonly timedOut: boolean;
    readonly aborted: boolean;
    /** The process, still running, when `detachOnTimeout` moved it. */
    readonly detached?: BackgroundProcess;
}

export interface BackgroundProcess {
    readonly pid: number | undefined;
    /** What is kept of its output, standard output and error interleaved:
     *  the newest `BACKGROUND_KEEP_CHARS` of it once it has written more. */
    output(): string;
    /** How many characters were dropped from the front of `output()`; absent
     *  is none. Offsets into the whole stream stay valid across the drop. */
    dropped?(): number;
    /** Null while it runs. */
    exitCode(): number | null | undefined;
    running(): boolean;
    kill(): void;
}

/** A long-lived process spoken to over its standard input and output (a
 *  language server). Its standard error is dropped. */
export interface PipedProcess {
    write(data: string | Buffer): void;
    onData(listener: (chunk: Buffer) => void): void;
    /** Once, when it exits or fails to start. */
    onExit(listener: () => void): void;
    kill(): void;
}

export interface FileStat {
    readonly kind: "file" | "directory" | "other";
    readonly size: number;
    readonly mtimeMs: number;
}

export interface Workspace {
    /** The checkout's absolute path. */
    readonly root: string;
    readonly platform: NodeJS.Platform;
    exec(argv: readonly string[], options?: ExecOptions): Promise<ExecResult>;
    spawnBackground(argv: readonly string[], options?: { cwd?: string }): BackgroundProcess;
    /** Absent where a workspace cannot hold a process open. */
    spawnPiped?(argv: readonly string[], options?: { cwd?: string }): PipedProcess;
    readFile(file: string): Promise<Buffer>;
    writeFile(file: string, data: string): Promise<void>;
    stat(file: string): Promise<FileStat | null>;
    /** One directory's entries, names only. */
    list(dir: string): Promise<{ name: string; kind: FileStat["kind"] }[]>;
    /** Whether a program is on the PATH. */
    has(program: string): Promise<boolean>;
    /**
     * The path with every symlink resolved; for a path that does not exist
     * yet, its nearest existing folder resolved and the rest appended. How the
     * file tools see a link that points out of the workspace (`paths.ts`).
     * Absent in a workspace that has no links to follow.
     */
    realpath?(file: string): Promise<string>;
}

/** The longest any one process's output is kept in memory. */
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
/** What a background process keeps of its output: the newest part, so a
 *  server that logs for hours holds a bounded buffer and its latest lines. */
export const BACKGROUND_KEEP_CHARS = 1024 * 1024;

/** The output written since `readAt` (an offset into the whole stream), and
 *  the offset to read from next time. Says how much was lost when the buffer
 *  rolled past an unread part. */
export function outputSince(proc: BackgroundProcess, readAt: number): { text: string; next: number; lost: number } {
    const all = proc.output();
    const dropped = proc.dropped?.() ?? 0;
    const from = Math.max(0, readAt - dropped);
    return { text: all.slice(from), next: dropped + all.length, lost: Math.max(0, dropped - readAt) };
}

function killTree(child: ChildProcess): void {
    if (child.pid === undefined || child.exitCode !== null) return;
    if (process.platform === "win32") {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        return;
    }
    try {
        // Started detached, so the negative pid is its whole process group.
        process.kill(-child.pid, "SIGKILL");
    } catch {
        child.kill("SIGKILL");
    }
}

/** A running child as a background process with a rolling buffer, seeded
 *  with what it already wrote. */
function rollingProcess(child: ChildProcess, seed: string) {
    let output = seed;
    let dropped = 0;
    let exit: number | null | undefined;
    const take = (chunk: Buffer) => {
        output += chunk.toString("utf8");
        if (output.length > BACKGROUND_KEEP_CHARS * 1.25) {
            const cut = output.length - BACKGROUND_KEEP_CHARS;
            output = output.slice(cut);
            dropped += cut;
        }
    };
    const process: BackgroundProcess = {
        pid: child.pid,
        output: () => output,
        dropped: () => dropped,
        exitCode: () => exit,
        running: () => exit === undefined,
        kill: () => killTree(child)
    };
    return { process, take, exit: (code: number | null) => void (exit = code) };
}

export function nodeWorkspace(root: string, baseEnv: NodeJS.ProcessEnv = process.env): Workspace {
    const absolute = path.resolve(root);
    const envOf = (extra?: Readonly<Record<string, string>>) => ({ ...baseEnv, ...extra });

    return {
        root: absolute,
        platform: process.platform,
        exec(argv, options = {}) {
            return new Promise((resolve) => {
                const [program, ...args] = argv;
                if (!program) {
                    resolve({ stdout: "", stderr: "no program", code: 127, timedOut: false, aborted: false });
                    return;
                }
                const child = spawn(program, args, {
                    cwd: options.cwd ?? absolute,
                    env: envOf(options.env),
                    detached: process.platform !== "win32",
                    windowsHide: true,
                    stdio: ["pipe", "pipe", "pipe"]
                });
                let stdout = "";
                let stderr = "";
                let timedOut = false;
                let aborted = false;
                // Set once the process moved to the background: its output goes there.
                let moved: ((chunk: Buffer) => void) | null = null;
                let movedExit: ((code: number | null) => void) | null = null;
                const take = (current: string, chunk: Buffer) =>
                    current.length >= MAX_CAPTURE_BYTES ? current : current + chunk.toString("utf8");
                child.stdout?.on("data", (chunk: Buffer) => (moved ? moved(chunk) : (stdout = take(stdout, chunk))));
                child.stderr?.on("data", (chunk: Buffer) => (moved ? moved(chunk) : (stderr = take(stderr, chunk))));
                const timer =
                    options.timeoutMs !== undefined
                        ? setTimeout(() => {
                              if (options.detachOnTimeout && child.exitCode === null) {
                                  const background = rollingProcess(child, `${stdout}${stderr}`);
                                  moved = background.take;
                                  movedExit = background.exit;
                                  options.signal?.removeEventListener("abort", onAbort);
                                  resolve({ stdout, stderr, code: null, timedOut: true, aborted: false, detached: background.process });
                                  return;
                              }
                              timedOut = true;
                              killTree(child);
                          }, options.timeoutMs)
                        : null;
                const onAbort = () => {
                    aborted = true;
                    killTree(child);
                };
                options.signal?.addEventListener("abort", onAbort, { once: true });
                if (options.signal?.aborted) onAbort();
                child.on("error", (error) => {
                    stderr += String(error.message);
                });
                child.on("close", (code) => {
                    if (timer) clearTimeout(timer);
                    options.signal?.removeEventListener("abort", onAbort);
                    if (movedExit) return movedExit(code);
                    resolve({ stdout, stderr, code: timedOut || aborted ? null : code, timedOut, aborted });
                });
                child.stdin?.on("error", () => undefined);
                child.stdin?.end(options.input ?? "");
            });
        },
        spawnBackground(argv, options = {}) {
            const [program, ...args] = argv;
            const child = spawn(program ?? "", args, {
                cwd: options.cwd ?? absolute,
                env: envOf(),
                detached: process.platform !== "win32",
                windowsHide: true,
                stdio: ["ignore", "pipe", "pipe"]
            });
            const rolling = rollingProcess(child, "");
            child.stdout?.on("data", rolling.take);
            child.stderr?.on("data", rolling.take);
            child.on("error", (error) => {
                rolling.take(Buffer.from(String(error.message)));
                rolling.exit(127);
            });
            child.on("close", (code) => {
                if (rolling.process.running()) rolling.exit(code);
            });
            return rolling.process;
        },
        spawnPiped(argv, options = {}) {
            const [program, ...args] = argv;
            const child = spawn(program ?? "", args, {
                cwd: options.cwd ?? absolute,
                env: envOf(),
                detached: process.platform !== "win32",
                windowsHide: true,
                stdio: ["pipe", "pipe", "ignore"]
            });
            const exits: (() => void)[] = [];
            let exited = false;
            const finish = () => {
                if (exited) return;
                exited = true;
                for (const listener of exits) listener();
            };
            child.on("error", finish);
            child.on("close", finish);
            child.stdin?.on("error", () => undefined);
            return {
                write: (data) => {
                    if (!exited) child.stdin?.write(data);
                },
                onData: (listener) => child.stdout?.on("data", listener),
                onExit: (listener) => (exited ? listener() : exits.push(listener)),
                kill: () => killTree(child)
            };
        },
        readFile: (file) => fs.readFile(file),
        async writeFile(file, data) {
            await fs.mkdir(path.dirname(file), { recursive: true });
            await fs.writeFile(file, data, "utf8");
        },
        async stat(file) {
            try {
                const info = await fs.stat(file);
                return {
                    kind: info.isFile() ? "file" : info.isDirectory() ? "directory" : "other",
                    size: info.size,
                    mtimeMs: info.mtimeMs
                };
            } catch {
                return null;
            }
        },
        async list(dir) {
            const entries = await fs.readdir(dir, { withFileTypes: true });
            return entries.map((entry) => ({
                name: entry.name,
                kind: entry.isFile() ? "file" : entry.isDirectory() ? "directory" : "other"
            }));
        },
        async realpath(file) {
            let dir = path.resolve(file);
            const rest: string[] = [];
            for (let depth = 0; depth < 256; depth++) {
                try {
                    return path.join(await fs.realpath(dir), ...[...rest].reverse());
                } catch {
                    // A link whose target does not exist yet is where a write
                    // would land: followed, never taken as the link's own place.
                    const link = await fs.lstat(dir).then((info) => info.isSymbolicLink(), () => false);
                    if (link) {
                        dir = path.resolve(path.dirname(dir), await fs.readlink(dir));
                        continue;
                    }
                    const parent = path.dirname(dir);
                    if (parent === dir) break;
                    rest.push(path.basename(dir));
                    dir = parent;
                }
            }
            // Links that never end: nowhere a tool may act.
            throw new Error(`${file} could not be resolved.`);
        },
        async has(program) {
            const probe =
                process.platform === "win32"
                    ? await this.exec(["where", program], { timeoutMs: 5_000 })
                    : await this.exec(["sh", "-c", 'command -v "$1"', "sh", program], { timeoutMs: 5_000 });
            return probe.code === 0 && probe.stdout.trim() !== "";
        }
    };
}

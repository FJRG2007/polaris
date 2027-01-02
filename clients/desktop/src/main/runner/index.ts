/**
 * This computer as a runner for Polar Code: the Electron half that pairs,
 * keeps the credential, and wires the connection, the sessions and the chat
 * turns to the real terminal, git, toolchain and network.
 *
 * Paired per Polaris: the credential (`runnerId`, `token`) is kept encrypted
 * with `safeStorage` in `<userData>/runner.bin`, by server origin, and the
 * runner connects to whichever Polaris the app is on. Work lives under
 * `<userData>/runner`; the managed tools under `<userData>/toolchain`.
 */

import { z } from "zod";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { findOnPath } from "./launch";
import { pathToFileURL } from "node:url";
import * as pins from "@toolchain/index";
import * as toolchain from "../toolchain";
import { showNotice } from "../notices";
import { openExternal } from "../open-external";
import { antivirusHelpUrl, antivirusNotice, blockedByAntivirus } from "../antivirus-help";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { homedir, hostname, release } from "node:os";
import { app, powerMonitor, powerSaveBlocker, safeStorage } from "electron";
import { version } from "../../../package.json";
import { ChatHost, type ClaudeSdk } from "./chat";
import * as localModels from "./local-models";
import * as hardware from "./hardware";
import { LocalInstaller } from "./model-install";
import { ComputerEngines } from "./computer-engine";
import { createServer } from "node:net";
import { execFile } from "node:child_process";
import { Folders } from "./folders";
import { saveWork } from "./save-work";
import { StayAwake } from "./stay-awake";
import { createReadStream } from "node:fs";
import * as workspace from "./workspace";
import * as transcript from "./transcript";
import * as snapshots from "./snapshots";
import * as control from "../computer-control";
import { copyFile, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import * as native from "./native-agent";
import { RunnerConnection, type RunnerFrame, type RunnerSocket, type RunnerState, type ServerFrame } from "./connection";
import { SessionHost, type SpawnTerminal, type Terminal, type ToolchainProgressFrame } from "./sessions";

export type { RunnerState } from "./connection";

/** What the screen shows about this computer. */
export interface ComputerState {
    readonly paired: boolean;
    readonly state: RunnerState;
    /** The tool being prepared now, or the failure that stopped it. */
    readonly preparing: ToolchainProgressFrame | null;
}

export type PairOutcome = { ok: true; } | { ok: false; reason: "code" | "offline" | "storage" | "limited"; };

const credentialSchema = z.object({ runnerId: z.string().uuid(), token: z.string().min(1).max(400) });
const storedSchema = z.record(z.string(), credentialSchema);
const pairAnswerSchema = z.object({ runnerId: z.string().uuid(), token: z.string().min(1).max(400), protocol: z.number().int() });
type Credential = z.infer<typeof credentialSchema>;

/** Sessions this computer holds at once. */
const MAX_SESSIONS = 8;

function credentialFile(): string {
    return join(app.getPath("userData"), "runner.bin");
}

function canKeep(): boolean {
    if (!safeStorage.isEncryptionAvailable()) return false;
    return process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text";
}

async function loadCredentials(): Promise<Record<string, Credential>> {
    if (!canKeep()) return {};
    try {
        const parsed = storedSchema.safeParse(JSON.parse(safeStorage.decryptString(await readFile(credentialFile()))));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

async function saveCredentials(all: Record<string, Credential>): Promise<void> {
    await writeFile(credentialFile(), safeStorage.encryptString(JSON.stringify(all)), { mode: 0o600 });
}

/** The folders a `path` session may use, encrypted like the credential. */
const folders = new Folders({
    read: async () => (canKeep() ? safeStorage.decryptString(await readFile(join(app.getPath("userData"), "runner-folders.bin"))) : null),
    write: async (json) => {
        if (!canKeep()) throw new Error("storage");
        await writeFile(join(app.getPath("userData"), "runner-folders.bin"), safeStorage.encryptString(json), { mode: 0o600 });
    }
});

/** The pseudo-terminal library, loaded once and only when a session starts,
 *  so an app whose package lacks it still runs everything else. */
let pty: { spawn: (file: string, args: string[], options: Record<string, unknown>) => Terminal & { onData: (l: (d: string) => void) => unknown; }; } | null | undefined;

function loadPty(): typeof pty {
    if (pty !== undefined) return pty;
    try {
        pty = createRequire(__filename)("node-pty") as typeof pty;
    } catch {
        pty = null;
    }
    return pty;
}

/** A terminal: a pseudo-terminal when the library loads, otherwise the
 *  program on plain pipes, which still runs a non-TUI agent. */
const spawnTerminal: SpawnTerminal = (file, args, options) => {
    const library = loadPty();
    if (library) {
        const term = library.spawn(file, args, { name: "xterm-256color", cols: options.cols, rows: options.rows, cwd: options.cwd, env: options.env, useConpty: true });
        return {
            onData: (listener) => void term.onData(listener),
            onExit: (listener) => void term.onExit(listener),
            write: (data) => term.write(data),
            resize: (cols, rows) => term.resize(cols, rows),
            kill: () => term.kill()
        };
    }
    const child = spawn(file, args, { cwd: options.cwd, env: options.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    return {
        onData: (listener) => {
            child.stdout.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
            child.stderr.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
        },
        onExit: (listener) => {
            child.once("error", () => listener({ exitCode: 127 }));
            child.once("exit", (code) => listener({ exitCode: code ?? 1 }));
        },
        write: (data) => void child.stdin.write(data),
        resize: () => undefined,
        kill: () => void child.kill()
    };
};

function git(args: string[], options: { cwd: string; env: Record<string, string>; }): Promise<number> {
    return new Promise((resolve) => {
        const command = findOnPath("git", options.env, process.platform, existsSync) ?? "git";
        const child = spawn(command, args, { cwd: options.cwd, env: options.env, windowsHide: true, stdio: "ignore" });
        child.once("error", () => resolve(127));
        child.once("exit", (code) => resolve(code ?? 1));
    });
}

/** How long one git read may run before it is stopped; under the server's
 *  wait, so an answer still arrives. */
const GIT_READ_TIMEOUT_MS = 12_000;

/** Git with an argument array and no shell, its stdout kept up to `maxBytes`
 *  and the rest counted, stopped past `GIT_READ_TIMEOUT_MS`. */
function gitRead(args: string[], options: workspace.GitReadOptions): Promise<workspace.GitOutput> {
    return new Promise((resolve) => {
        const command = findOnPath("git", options.env, process.platform, existsSync) ?? "git";
        const child = spawn(command, args, { cwd: options.cwd, env: options.env, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
        const chunks: Buffer[] = [];
        let kept = 0;
        let total = 0;
        const timer = setTimeout(() => child.kill(), options.timeoutMs ?? GIT_READ_TIMEOUT_MS);
        child.stdout.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (kept >= options.maxBytes) return;
            const piece = chunk.subarray(0, options.maxBytes - kept);
            chunks.push(piece);
            kept += piece.length;
        });
        const done = (code: number) => {
            clearTimeout(timer);
            resolve({ code, stdout: Buffer.concat(chunks), total });
        };
        child.once("error", () => done(127));
        child.once("close", (code) => done(code ?? 1));
    });
}

/** Newlines in a file, read as a stream; null when a NUL shows up in the
 *  first bytes, as git calls a file binary. */
function countLines(path: string): Promise<number | null> {
    return new Promise((resolve, reject) => {
        let seen = 0;
        let lines = 0;
        const stream = createReadStream(path);
        stream.on("data", (chunk: Buffer | string) => {
            const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
            if (seen < workspace.BINARY_PROBE_BYTES && bytes.subarray(0, workspace.BINARY_PROBE_BYTES - seen).includes(0)) {
                stream.destroy();
                return resolve(null);
            }
            seen += bytes.length;
            for (let index = bytes.indexOf(10); index !== -1; index = bytes.indexOf(10, index + 1)) lines++;
        });
        stream.once("error", reject);
        stream.once("end", () => resolve(lines));
    });
}

const workspaceDeps: workspace.WorkspaceDeps = {
    gitRead,
    realpath: (path) => realpath(path),
    lstat: async (path) => {
        const stat = await lstat(path).catch(() => null);
        return stat ? { size: stat.size, file: stat.isFile() } : null;
    },
    readHead: async (path, maxBytes) => {
        const handle = await open(path, "r");
        try {
            const buffer = Buffer.alloc(maxBytes);
            const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
            return buffer.subarray(0, bytesRead);
        } finally {
            await handle.close();
        }
    },
    countLines
};

const snapshotDeps: snapshots.SnapshotDeps = {
    gitRead,
    exists: async (path) => (await stat(path).catch(() => null)) !== null,
    mkdir: async (path) => {
        await mkdir(path, { recursive: true });
    },
    copyFile: (from, to) => copyFile(from, to).then(
        () => true,
        () => false
    ),
    writeFile: (path, text) => writeFile(path, text)
};

const transcriptDeps: transcript.TranscriptDeps = {
    realpath: (path) => realpath(path),
    stat: async (path) => {
        const found = await stat(path).catch(() => null);
        return found ? { size: found.size, file: found.isFile() } : null;
    },
    read: async (path, offset, length) => {
        const handle = await open(path, "r");
        try {
            const buffer = Buffer.alloc(length);
            const { bytesRead } = await handle.read(buffer, 0, length, offset);
            return buffer.subarray(0, bytesRead);
        } finally {
            await handle.close();
        }
    }
};

class RunnerService {
    #server: string | null = null;
    #connection: RunnerConnection | null = null;
    #state: RunnerState = "stopped";
    #paired = false;
    /** This computer's id on the Polaris in use, once paired there. */
    #runnerId: string | null = null;
    #preparing: ToolchainProgressFrame | null = null;
    readonly #listeners = new Set<(state: ComputerState) => void>();
    readonly #root = () => join(app.getPath("userData"), "runner");
    readonly #toolRoot = () => join(app.getPath("userData"), "toolchain");
    /** A task left for the night finds the computer awake. */
    readonly #awake = new StayAwake({
        hold: () => {
            const blocker = powerSaveBlocker.start("prevent-app-suspension");
            return () => powerSaveBlocker.stop(blocker);
        },
        onBattery: () => powerMonitor.isOnBatteryPower()
    });
    readonly #sessions = new SessionHost({
        root: join(app.getPath("userData"), "runner"),
        platform: process.platform,
        allowedFolders: () => folders.list(this.#server),
        send: (frame) => this.#work(frame),
        spawnTerminal,
        prepare: (agents, onProgress) => this.#prepare(agents, onProgress),
        git,
        exists: existsSync,
        mkdir: async (dir) => void (await mkdir(dir, { recursive: true })),
        writeFile: (file, text, mode) => writeFile(file, text, { encoding: "utf8", ...(mode ? { mode } : {}) }),
        maxSessions: MAX_SESSIONS,
        log: (message) => console.warn(message),
        nativeBundle: (bundle) =>
            native.ensureBundle(bundle, join(app.getPath("userData"), "runner"), {
                server: this.#server,
                fetch: (url, init) => fetch(url, init),
                readFile: (file) => readFile(file).catch(() => null),
                writeFile: (file, data) => writeFile(file, data),
                rename: (from, to) => rename(from, to),
                mkdir: async (dir) => void (await mkdir(dir, { recursive: true })),
                list: (dir) => readdir(dir).catch(() => []),
                remove: (file) => unlink(file)
            }),
        // The released app keeps Electron's RunAsNode fuse off
        // (forge.config.js), so only a development build can stand in for Node;
        // the toolchain's own Node is there once a session is prepared.
        nodeFallback: { execPath: process.execPath, runAsNode: !app.isPackaged }
    });
    /** The private addresses the person allowed model servers on (`local.config`). */
    #lanHosts: string[] = [];
    /** Looks again for model servers started or stopped since the last look. */
    #modelWatch: ReturnType<typeof setInterval> | null = null;
    #modelsSeen = "";
    readonly #local = new localModels.LocalChat({
        send: (frame) => this.#work(frame),
        lanHosts: () => this.#lanHosts,
        engines: {
            route: async (tag, context) => {
                // Stopped engines start again for the turn that needs them.
                if (this.#engines.stopped) await this.#installer.ensureRunning();
                return this.#engines.route(tag, context);
            },
            settingsFor: (tag) => this.#engines.settingsFor(tag)
        }
    });
    /** The last Ollama listing, announced while the person has the engines stopped. */
    #ollamaListed: localModels.LocalServer | null = null;
    /** Hardware read at most this often; GPUs and RAM do not change in a session. */
    #hardware: { at: number; value: Promise<Awaited<ReturnType<typeof hardware.detectHardware>>>; } | null = null;
    #announceTimer: ReturnType<typeof setTimeout> | null = null;
    readonly #modelsDir = () => join(app.getPath("userData"), "models");
    readonly #installer: LocalInstaller = new LocalInstaller({
        platform: process.platform,
        arch: process.arch,
        toolRoot: join(app.getPath("userData"), "toolchain"),
        modelsDir: join(app.getPath("userData"), "models"),
        fetch: (input, init) => fetch(input, init),
        install: (item, onProgress, signal) =>
            toolchain.installTool(item, {
                root: this.#toolRoot(),
                platform: process.platform,
                fetch,
                run: toolchain.spawnRun,
                signal,
                onProgress: (progress) => {
                    if (progress.step === "download" || progress.step === "verify" || progress.step === "install") onProgress(progress.received, progress.total, progress.step);
                }
            }),
        serve: (file, env) => {
            const child = spawn(file, ["serve"], { env, windowsHide: true, stdio: "ignore" });
            const exited = new Promise<number>((resolve) => {
                child.once("error", () => resolve(1));
                child.once("exit", (code) => resolve(code ?? 1));
            });
            return { kill: () => void child.kill(), exited };
        },
        hardware: () => this.#readHardware(),
        freeDisk: (dir) => hardware.defaultFreeDisk(dir),
        changed: () => this.#announceSoon(),
        engines: () => this.#engines
    });
    readonly #engines: ComputerEngines = new ComputerEngines({
        platform: process.platform,
        arch: process.arch,
        toolRoot: this.#toolRoot(),
        modelsDirs: [this.#modelsDir(), process.env.OLLAMA_MODELS ?? join(homedir(), ".ollama", "models")],
        fetch: (url, init) => fetch(url, init),
        install: (root, item) =>
            toolchain.installTool(item, { root, platform: process.platform, fetch: (url, init) => fetch(url, init), run: toolchain.spawnRun }),
        spawn: (file, args, env) => spawnKept(file, args, env),
        freePort,
        gpuVendors: async () => (await this.#readHardware()).gpus.map((gpu) => gpu.vendor),
        ollama: {
            ensureRunning: () => this.#installer.ensureRunning(),
            stop: () => this.#installer.stop()
        },
        read: (file) => readFile(file, "utf8").catch(() => null),
        write: async (file, text) => {
            await writeFile(`${file}.tmp`, text);
            await rename(`${file}.tmp`, file);
        },
        exists: existsSync,
        remove: (dir) => rm(dir, { recursive: true, force: true }),
        list: (dir) => readdir(dir).catch(() => []),
        stateFile: join(app.getPath("userData"), "local-engine.json"),
        changed: () => this.#announceSoon()
    });

    /** What it serves, with its stopped Ollama's models still offered: a turn starts it again. */
    #listed(found: localModels.LocalServer[]): localModels.LocalServer[] {
        const own = found.find((one) => one.server === "ollama" && one.host === "loopback") ?? null;
        if (own) this.#ollamaListed = own;
        return !own && this.#engines.stopped && this.#installer.runtime() && this.#ollamaListed ? [...found, this.#ollamaListed] : found;
    }
    readonly #chat = new ChatHost({
        send: (frame) => this.#work(frame),
        prepare: () => this.#prepareChat(),
        cwd: join(app.getPath("userData"), "runner", "chat"),
        log: (message) => console.warn(message)
    });

    /** Sends what an agent here did, and keeps the computer awake for it. */
    #work(frame: RunnerFrame): boolean {
        this.#awake.sent(frame);
        return this.#connection?.send(frame) ?? false;
    }

    snapshot(): ComputerState {
        return {
            paired: this.#paired,
            state: this.#state,
            preparing: this.#preparing,
            ...(this.#paired && this.#runnerId ? { runnerId: this.#runnerId } : {})
        };
    }

    listen(listener: (state: ComputerState) => void): () => void {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }

    #changed(): void {
        const state = this.snapshot();
        for (const listener of this.#listeners) listener(state);
    }

    /** Connect for this Polaris (or none), replacing any other connection. */
    async use(server: string | null): Promise<void> {
        if (server === this.#server && this.#connection) return;
        this.#disconnect();
        this.#server = server;
        if (!server) return this.#changed();
        await folders.load();
        this.#lanHosts = await this.#loadLanHosts();
        const credential = (await loadCredentials())[server];
        this.#paired = Boolean(credential);
        this.#runnerId = credential?.runnerId ?? null;
        if (credential && this.#server === server) this.#connect(server, credential);
        this.#changed();
    }

    #disconnect(): void {
        this.#sessions.stopAll();
        this.#chat.cancelAll();
        this.#local.cancelAll();
        this.#awake.clear();
        if (this.#modelWatch) clearInterval(this.#modelWatch);
        this.#modelWatch = null;
        this.#connection?.stop();
        this.#connection = null;
        this.#state = "stopped";
    }

    #connect(server: string, credential: Credential): void {
        const connection = new RunnerConnection({
            server,
            token: credential.token,
            runnerVersion: version,
            openSocket: (url, headers) => new WebSocket(url, { headers } as unknown as string[]) as unknown as RunnerSocket,
            capabilities: () => this.#capabilities(),
            sessions: () => this.#sessions.ids(),
            onCommand: (frame) => {
                this.#awake.command(frame);
                if (this.#sessions.handle(frame) || this.#local.handle(frame) || this.#installer.handle(frame) || this.#chat.handle(frame)) return;
                if (frame.type === "local.config") void this.#saveLanHosts(frame.lanHosts);
                if (frame.type === "toolchain.prepare") void this.#prepareRequested(frame.requestId, frame.agents);
                if (frame.type === "workspace.read") void this.#readWorkspace(frame);
                if (frame.type === "transcript.read") void this.#readTranscript(frame);
                if (frame.type === "snapshot.run") void this.#runSnapshot(frame);
                if (frame.type === "work.save") void this.#saveWork(frame);
                if (frame.type === "computer.run") void this.#runComputer(frame);
            },
            onState: (state) => {
                this.#state = state;
                if (state === "unpaired") void this.#forgetCredential(server);
                this.#changed();
            },
            log: (message) => console.warn(message)
        });
        this.#connection = connection;
        connection.start();
        this.#modelWatch = setInterval(() => void this.#announceModelsIfChanged(), MODEL_WATCH_MS);
        this.#modelWatch.unref?.();
        // The runtime Polaris installed comes back with the app; nothing to do otherwise.
        void this.#installer.ensureRunning().then((up) => up && this.#announceSoon());
    }

    /** Stop what this app started (the managed model runtime) as it quits. */
    dispose(): void {
        this.#engines.dispose();
        this.#installer.dispose();
    }

    #readHardware() {
        const now = Date.now();
        if (!this.#hardware || now - this.#hardware.at > HARDWARE_TTL_MS) {
            this.#hardware = {
                at: now,
                value: hardware.detectHardware({ platform: process.platform, arch: process.arch, read: readProgram, modelsDir: this.#modelsDir() })
            };
        }
        return this.#hardware.value;
    }

    /** Announce capabilities once things settle: install progress changes
     *  many times a second, the screen needs it about once one. */
    #announceSoon(): void {
        if (this.#announceTimer) return;
        this.#announceTimer = setTimeout(() => {
            this.#announceTimer = null;
            const connection = this.#connection;
            if (connection && this.#state === "online") void this.#capabilities().then((frame) => connection.send(frame));
        }, ANNOUNCE_MS);
        this.#announceTimer.unref?.();
    }

    async pair(code: string): Promise<PairOutcome> {
        const server = this.#server;
        if (!server) return { ok: false, reason: "offline" };
        if (!canKeep()) return { ok: false, reason: "storage" };
        let res: Response;
        try {
            res = await fetch(new URL("/api/computers/pair", server), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ code: code.trim().slice(0, 20), name: hostname().slice(0, 60) || "Computer" }),
                signal: AbortSignal.timeout(15_000)
            });
        } catch {
            return { ok: false, reason: "offline" };
        }
        if (res.status === 429) return { ok: false, reason: "limited" };
        if (!res.ok) return { ok: false, reason: res.status === 400 ? "code" : "offline" };
        const answer = pairAnswerSchema.safeParse(await res.json().catch(() => null));
        if (!answer.success) return { ok: false, reason: "offline" };
        await saveCredentials({ ...(await loadCredentials()), [server]: { runnerId: answer.data.runnerId, token: answer.data.token } });
        this.#disconnect();
        this.#paired = true;
        this.#runnerId = answer.data.runnerId;
        this.#connect(server, answer.data);
        this.#changed();
        return { ok: true };
    }

    /** The folders chosen for the Polaris open here. */
    async folders(): Promise<readonly string[]> {
        await folders.load();
        return folders.list(this.#server);
    }

    /** Keep a folder the person chose in the native dialog. Null when there is
     *  no Polaris open or nowhere safe to keep it. */
    async addFolder(folder: string): Promise<readonly string[] | null> {
        if (!this.#server || !canKeep()) return null;
        return folders.add(this.#server, folder);
    }

    async removeFolder(folder: string): Promise<readonly string[] | null> {
        if (!this.#server || !canKeep()) return null;
        return folders.remove(this.#server, folder);
    }

    async forget(): Promise<void> {
        const server = this.#server;
        this.#disconnect();
        if (server) await this.#forgetCredential(server);
        this.#changed();
    }

    async #forgetCredential(server: string): Promise<void> {
        const all = await loadCredentials();
        delete all[server];
        await saveCredentials(all).catch(() => undefined);
        if (server === this.#server) {
            this.#paired = false;
            this.#runnerId = null;
        }
    }

    /** Prepare the base tools and Claude Code now, from the desktop's own
     *  Try again. */
    async prepareNow(): Promise<boolean> {
        const result = await this.#prepare(["claude"], () => undefined);
        return result.ok;
    }

    /** One step on this computer's screen; refused there unless the person allowed it. */
    async #runComputer(frame: Extract<ServerFrame, { type: "computer.run"; }>): Promise<void> {
        const answer = await control.engine.run(frame.taskId, frame.op);
        this.#connection?.send({ type: "computer.answer", requestId: frame.requestId, answer });
    }

    /** Announce again: what this computer offers changed. */
    async announce(): Promise<void> {
        if (this.#connection && this.#state === "online") this.#connection.send({ ...(await this.#capabilities()), type: "capabilities" });
    }

    async #readWorkspace(frame: Extract<ServerFrame, { type: "workspace.read"; }>): Promise<void> {
        const answer = await workspace.readWorkspace(this.#sessions.checkout(frame.sessionId), frame.query, workspaceDeps).catch((error: unknown) => {
            console.warn(`runner: workspace read for ${frame.sessionId} failed: ${String(error)}`);
            return { kind: "nocheckout" } as const;
        });
        this.#connection?.send({ type: "workspace.answer", requestId: frame.requestId, sessionId: frame.sessionId, answer });
    }

    async #saveWork(frame: Extract<ServerFrame, { type: "work.save"; }>): Promise<void> {
        const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
        const answer = await saveWork(this.#sessions.workplace(frame.sessionId, env), frame.request, gitRead).catch((error: unknown) => {
            console.warn(`runner: the work of ${frame.sessionId} could not be saved: ${String(error)}`);
            return { kind: "failed" } as const;
        });
        this.#work({ type: "work.answer", requestId: frame.requestId, sessionId: frame.sessionId, answer });
    }

    async #runSnapshot(frame: Extract<ServerFrame, { type: "snapshot.run"; }>): Promise<void> {
        const answer = await snapshots.runSnapshot(this.#sessions.checkout(frame.sessionId), frame.action, snapshotDeps).catch((error: unknown) => {
            console.warn(`runner: snapshot ${frame.action.kind} for ${frame.sessionId} failed: ${String(error)}`);
            return { kind: "failed" } as const;
        });
        this.#connection?.send({ type: "snapshot.answer", requestId: frame.requestId, sessionId: frame.sessionId, answer });
    }

    async #readTranscript(frame: Extract<ServerFrame, { type: "transcript.read"; }>): Promise<void> {
        const checkout = this.#sessions.checkout(frame.sessionId);
        const roots = transcript.transcriptRoots({ ...process.env, ...checkout?.env }, homedir());
        const answer = await transcript.readTranscriptPiece(checkout !== null, frame.path, frame.query, roots, transcriptDeps).catch((error: unknown) => {
            console.warn(`runner: transcript read for ${frame.sessionId} failed: ${String(error)}`);
            return { kind: "missing" } as const;
        });
        this.#connection?.send({ type: "transcript.answer", requestId: frame.requestId, sessionId: frame.sessionId, answer });
    }

    async #prepareRequested(requestId: string, agents: string[]): Promise<void> {
        await this.#prepare(agents, (progress) => this.#connection?.send({ type: "toolchain.progress", requestId, ...progress }));
    }

    async #prepare(agents: string[], onProgress: (progress: ToolchainProgressFrame) => void): Promise<{ ok: true; env: Record<string, string>; } | { ok: false; tool: string; code: string; }> {
        const { downloads } = toolchain.plan(process.platform, process.arch, agents);
        const result = await toolchain.prepareToolchain(downloads, {
            root: this.#toolRoot(),
            platform: process.platform,
            fetch,
            run: toolchain.spawnRun,
            onProgress: (progress) => {
                const frame: ToolchainProgressFrame = { ...progress, tool: progress.tool };
                this.#preparing = progress.step === "ready" ? null : frame;
                this.#changed();
                onProgress(frame);
            }
        });
        // The page says it failed; the notice says what to do about it.
        if (blockedByAntivirus(result)) showNotice(antivirusNotice("toolchain", { guide: () => openExternal(antivirusHelpUrl(app.getLocale())) }));
        return result;
    }

    /** Claude Code and the Agent SDK beside it, and the SDK loaded. */
    async #prepareChat(): Promise<{ env: Record<string, string>; claudePath: string; sdk: ClaudeSdk; } | null> {
        const prepared = await this.#prepare(["claude"], () => undefined);
        if (!prepared.ok) return null;
        const platform = process.platform;
        const node = pins.resolveToolchainDownload("node", platform, process.arch);
        if (!node) return null;
        const sdk = sdkDownload();
        const installed = await toolchain.prepareToolchain([node, sdk], { root: this.#toolRoot(), platform, fetch, run: toolchain.spawnRun });
        if (!installed.ok) return null;
        const claudePath = findOnPath("claude", prepared.env, platform, existsSync);
        if (!claudePath) return null;
        await mkdir(join(this.#root(), "chat"), { recursive: true });
        const dir = pins.toolchainToolDir(this.#toolRoot(), platform, sdk);
        const packageDir = platform === "win32" ? join(dir, "node_modules", ...pins.TOOLCHAIN_CLAUDE_AGENT_SDK.name.split("/")) : join(dir, "lib", "node_modules", ...pins.TOOLCHAIN_CLAUDE_AGENT_SDK.name.split("/"));
        const manifest = z.object({ main: z.string().optional(), module: z.string().optional() }).safeParse(JSON.parse(await readFile(join(packageDir, "package.json"), "utf8")));
        const entry = join(packageDir, (manifest.success ? (manifest.data.main ?? manifest.data.module) : undefined) ?? "sdk.mjs");
        const loaded = (await import(pathToFileURL(entry).href)) as ClaudeSdk;
        return { env: prepared.env, claudePath, sdk: loaded };
    }

    async #announceModelsIfChanged(): Promise<void> {
        const connection = this.#connection;
        if (!connection || this.#state !== "online") return;
        const servers = await localModels.detectLocalServers(this.#lanHosts, fetch, localModels.readableServers(this.#connection?.localServers));
        // A model Ollama let go of after its keep-alive changes no listing, only what is loaded.
        const found = JSON.stringify([servers, (await this.#engines.snapshot()).loaded.map((entry) => `${entry.engine}:${entry.tag}`)]);
        if (found === this.#modelsSeen) return;
        this.#modelsSeen = found;
        connection.send({ ...(await this.#capabilities()), type: "capabilities" });
    }

    #lanHostsFile(): string {
        return join(this.#root(), "local-models.json");
    }

    async #loadLanHosts(): Promise<string[]> {
        try {
            const parsed = z.object({ lanHosts: z.array(z.string().max(80)).max(50) }).safeParse(JSON.parse(await readFile(this.#lanHostsFile(), "utf8")));
            return parsed.success ? localModels.cleanLanHosts(parsed.data.lanHosts) : [];
        } catch {
            return [];
        }
    }

    /** Keep the person's LAN addresses (private ones only) and announce what is
     *  found there, so the screen that set them shows it at once. */
    async #saveLanHosts(hosts: readonly string[]): Promise<void> {
        this.#lanHosts = localModels.cleanLanHosts(hosts);
        try {
            await mkdir(this.#root(), { recursive: true });
            await writeFile(this.#lanHostsFile(), JSON.stringify({ lanHosts: this.#lanHosts }));
        } catch (error) {
            console.warn("runner: could not keep the LAN model addresses", error);
        }
        const connection = this.#connection;
        if (connection) connection.send({ ...(await this.#capabilities()), type: "capabilities" });
    }

    async #capabilities() {
        const platform = process.platform;
        const toolRoot = this.#toolRoot();
        const ready: { tool: string; version: string; }[] = [];
        for (const download of toolchain.plan(platform, process.arch, [...pins.TOOLCHAIN_AGENTS]).downloads) {
            const at = await toolchain.readyVersion(toolRoot, platform, download).catch(() => null);
            if (at) ready.push({ tool: download.tool, version: at.slice(0, 60) });
        }
        const agentSet = new Set<string>(pins.TOOLCHAIN_AGENTS);
        return {
            type: "capabilities" as const,
            os: { platform: platform as "win32" | "darwin" | "linux", release: release().slice(0, 80), arch: process.arch.slice(0, 20) },
            hostname: hostname().slice(0, 120),
            shells: [],
            clis: ready.filter((item) => agentSet.has(item.tool)).map((item) => ({ id: item.tool, version: item.version, signedIn: "unknown" as const })),
            maxSessions: MAX_SESSIONS,
            features: ["toolchain", "claude-chat", "workspace-read", "transcript-read", "local-models", "workspace-snapshot", "local-install", "native-agent", "hf-pull", "local-engine", "save-work", ...(control.computerControlOn() ? ["computer-control"] : [])],
            toolchain: ready,
            localModels: this.#listed(await localModels.detectLocalServers(this.#lanHosts, fetch, localModels.readableServers(this.#connection?.localServers))),
            localEngine: await this.#engines.snapshot(),
            lanHosts: this.#lanHosts,
            hardware: await this.#readHardware(),
            ...(this.#installer.runtime() ? { localRuntime: this.#installer.runtime() } : {}),
            localJobs: this.#installer.jobs()
        };
    }
}

/** The Agent SDK as a toolchain download: an npm tarball installed by the
 *  managed npm, integrity-checked like the agent CLIs. */
/** How often the runner looks again for model servers on this computer. */
const MODEL_WATCH_MS = 60_000;
/** How much of a program's output is kept: enough for what it says while loading. */
const OUTPUT_KEPT = 64 * 1024;

/** A long-running program with no shell and no window, its last words kept. */
function spawnKept(file: string, args: readonly string[], env: Record<string, string>): { kill(): void; exited: Promise<number>; output(): string; } {
    const child = spawn(file, [...args], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    const keep = (chunk: Buffer) => {
        said = (said + chunk.toString("utf8")).slice(-OUTPUT_KEPT);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const exited = new Promise<number>((resolve) => {
        child.once("error", () => resolve(1));
        child.once("exit", (code) => resolve(code ?? 1));
    });
    return { kill: () => void child.kill(), exited, output: () => said };
}

/** A port nothing on loopback holds right now. */
function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            server.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
        });
    });
}

/** How long the hardware reading is kept. */
const HARDWARE_TTL_MS = 5 * 60_000;
/** Fewest milliseconds between two capability announcements for install progress. */
const ANNOUNCE_MS = 1500;

/** A program's stdout, run with an argument array, no shell, no window, and
 *  a short timeout; null when it is missing or fails. */
function readProgram(file: string, args: readonly string[]): Promise<string | null> {
    return new Promise((resolve) => {
        execFile(file, [...args], { windowsHide: true, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => resolve(error ? null : String(stdout)));
    });
}

export function sdkDownload(): pins.ToolchainDownload {
    const sdk = pins.TOOLCHAIN_CLAUDE_AGENT_SDK;
    return {
        // Not an agent of its own: a library kept beside Claude Code.
        tool: "claude-agent-sdk" as pins.ToolchainTool,
        version: sdk.version,
        url: pins.npmTarballUrl(sdk.name, sdk.version),
        archive: "npm",
        integrity: sdk.integrity,
        binDirs: [],
        command: ""
    };
}

let service: RunnerService | null = null;

/** The one runner, made on first use (after the app has its paths). */
export function runner(): RunnerService {
    service ??= new RunnerService();
    return service;
}

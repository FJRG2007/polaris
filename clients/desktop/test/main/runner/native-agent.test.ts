import { createHash } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as launch from "@/main/runner/launch";
import * as native from "@/main/runner/native-agent";
import type { RunnerFrame } from "@/main/runner/connection";
import { SessionHost, type Terminal } from "@/main/runner/sessions";
import { serverMessageSchema, runnerCapabilitiesSchema, runnerHasFeature } from "../../../../../dashboard/packages/core/src/runner-protocol";

const SESSION_ID = "4a1f7a52-8a9c-4f0e-9b7d-2c5e6f1a3b4c";
const ROOT = join("/fixture", "runner");
const TOKEN = "session-secret-token-0123456789";
const BUNDLE = new TextEncoder().encode("console.log('polaris-agent');\n");
const DIGEST = createHash("sha256").update(BUNDLE).digest("hex");

const start: launch.SessionStart = {
    v: 1,
    type: "session.start",
    sessionId: SESSION_ID,
    cli: "polaris-native",
    command: null,
    model: "claude-sonnet",
    effort: "high",
    permissionMode: "edits",
    repository: { kind: "clone", url: "https://github.com/octo/repo.git", fullName: "octo/repo" },
    branch: "polar/fix-1",
    baseRef: "main",
    worktree: true,
    prompt: null,
    report: { url: "https://polaris.example.test/api/agents/sessions/x/events", token: TOKEN },
    cols: 120,
    rows: 40,
    workflowSize: null,
    maxAgents: 3,
    native: {
        bundle: { path: "/api/agents/native/bundle", sha256: DIGEST, bytes: BUNDLE.byteLength },
        env: {
            POLARIS_URL: "https://polaris.example.test",
            POLARIS_SESSION_ID: SESSION_ID,
            POLARIS_SESSION_TOKEN: TOKEN,
            POLARIS_MODEL: "anthropic/claude-sonnet",
            POLARIS_REPOSITORY: "octo/repo",
            POLARIS_EFFORT: "high"
        }
    }
};

/** A file system in a map, and a fetch that serves `body` for the bundle. */
function fakeDeps(body: Uint8Array | null, server: string | null = "https://polaris.example.test") {
    const files = new Map<string, Uint8Array>();
    const fetched: string[] = [];
    const deps: native.BundleDeps = {
        server,
        fetch: async (url) => {
            fetched.push(url);
            if (!body) throw new Error("offline");
            // A copy on its own ArrayBuffer, which is what a response body takes.
            return new Response(new Uint8Array(body), { status: 200 });
        },
        readFile: async (file) => files.get(file) ?? null,
        writeFile: async (file, data) => void files.set(file, data),
        rename: async (from, to) => {
            files.set(to, files.get(from)!);
            files.delete(from);
        },
        mkdir: async () => undefined,
        list: async (dir) => [...files.keys()].filter((file) => file.startsWith(dir)).map((file) => file.slice(dir.length + 1)),
        remove: async (file) => void files.delete(file)
    };
    return { deps, files, fetched };
}

describe("protocol", () => {
    it("parses a start with the native launch, and an old one without it", () => {
        expect(serverMessageSchema.safeParse(start).success).toBe(true);
        const { native: _native, ...old } = start;
        expect(serverMessageSchema.safeParse(old).success).toBe(true);
    });

    it("refuses a bundle path that leaves the API, a bad digest, or a value with a newline", () => {
        const bad = (patch: (frame: typeof start) => unknown) => serverMessageSchema.safeParse(patch(structuredClone(start))).success;
        expect(bad((frame) => ({ ...frame, native: { ...frame.native, bundle: { ...frame.native!.bundle, path: "https://elsewhere.test/x" } } }))).toBe(false);
        expect(bad((frame) => ({ ...frame, native: { ...frame.native, bundle: { ...frame.native!.bundle, path: "/api/../etc" } } }))).toBe(false);
        expect(bad((frame) => ({ ...frame, native: { ...frame.native, bundle: { ...frame.native!.bundle, sha256: "abc" } } }))).toBe(false);
        expect(bad((frame) => ({ ...frame, native: { ...frame.native, env: { ...frame.native!.env, POLARIS_MODEL: "a\nb" } } }))).toBe(false);
    });

    it("announces native-agent from this runner; an old runner's capabilities do not", () => {
        const base = { v: 1, type: "capabilities", os: { platform: "linux", release: "6", arch: "x64" }, hostname: "pc", shells: [], clis: [], maxSessions: 8 };
        const old = runnerCapabilitiesSchema.parse({ ...base, features: ["toolchain", "local-install"] });
        const current = runnerCapabilitiesSchema.parse({ ...base, features: ["toolchain", "native-agent"] });
        expect(runnerHasFeature(old, "native-agent")).toBe(false);
        expect(runnerHasFeature(current, "native-agent")).toBe(true);
    });
});

describe("ensureBundle", () => {
    it("downloads from this runner's Polaris, checks the digest, and keeps it by digest", async () => {
        const { deps, files, fetched } = fakeDeps(BUNDLE);
        const answer = await native.ensureBundle(start.native!.bundle, ROOT, deps);
        expect(answer).toEqual({ ok: true, file: native.bundleFile(ROOT, DIGEST) });
        expect(fetched).toEqual(["https://polaris.example.test/api/agents/native/bundle"]);
        expect(files.get(native.bundleFile(ROOT, DIGEST))).toEqual(BUNDLE);
        expect([...files.keys()].some((file) => file.endsWith(".part"))).toBe(false);
        // The next session of the same build reads the kept copy.
        const again = await native.ensureBundle(start.native!.bundle, ROOT, deps);
        expect(again.ok).toBe(true);
        expect(fetched).toHaveLength(1);
    });

    it("refuses a copy whose digest or size differs, and writes nothing", async () => {
        const altered = new TextEncoder().encode("console.log('polaris-agenT');\n");
        const { deps, files } = fakeDeps(altered);
        expect(await native.ensureBundle(start.native!.bundle, ROOT, deps)).toEqual({ ok: false, reason: "digest" });
        expect(files.size).toBe(0);
        const longer = fakeDeps(new Uint8Array([...BUNDLE, 10]));
        expect(await native.ensureBundle(start.native!.bundle, ROOT, longer.deps)).toEqual({ ok: false, reason: "digest" });
    });

    it("downloads again over a kept copy that no longer matches", async () => {
        const { deps, files, fetched } = fakeDeps(BUNDLE);
        files.set(native.bundleFile(ROOT, DIGEST), new TextEncoder().encode("tampered"));
        expect((await native.ensureBundle(start.native!.bundle, ROOT, deps)).ok).toBe(true);
        expect(fetched).toHaveLength(1);
        expect(files.get(native.bundleFile(ROOT, DIGEST))).toEqual(BUNDLE);
    });

    it("says download when offline or not connected, and clears older builds after a new one", async () => {
        expect(await native.ensureBundle(start.native!.bundle, ROOT, fakeDeps(null).deps)).toEqual({ ok: false, reason: "download" });
        expect(await native.ensureBundle(start.native!.bundle, ROOT, fakeDeps(BUNDLE, null).deps)).toEqual({ ok: false, reason: "download" });
        const { deps, files } = fakeDeps(BUNDLE);
        const older = native.bundleFile(ROOT, "0".repeat(64));
        files.set(older, new Uint8Array([1]));
        await native.ensureBundle(start.native!.bundle, ROOT, deps);
        expect(files.has(older)).toBe(false);
    });
});

describe("nativeLaunch", () => {
    const dirs = { workdir: "/w", stateDir: "/s" };

    it("runs the bundle with the toolchain's Node, the launch variables in the environment only", () => {
        const answer = native.nativeLaunch(start, "/b/agent.mjs", { PATH: "/tc/bin" }, "linux", (file) => file === "/tc/bin/node", null, dirs);
        expect(answer.ok).toBe(true);
        if (!answer.ok) return;
        expect(answer.command).toBe("/tc/bin/node");
        expect(answer.args).toEqual(["/b/agent.mjs", "--permission-mode", "acceptEdits"]);
        expect(answer.args.join(" ")).not.toContain(TOKEN);
        expect(answer.env).toMatchObject({
            POLARIS_SESSION_TOKEN: TOKEN,
            POLARIS_URL: "https://polaris.example.test",
            POLARIS_MODEL: "anthropic/claude-sonnet",
            POLARIS_PLACE: "computer",
            POLARIS_WORKDIR: "/w",
            POLARIS_STATE_DIR: "/s",
            POLARIS_MAX_AGENTS: "3",
            PATH: "/tc/bin"
        });
        expect(answer.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    });

    it("falls back to this app as Node only where that may run, and says node otherwise", () => {
        const fallback = native.nativeLaunch(start, "/b/agent.mjs", { PATH: "/none" }, "linux", () => false, { execPath: "/app/polaris", runAsNode: true }, dirs);
        expect(fallback).toMatchObject({ ok: true, command: "/app/polaris", env: { ELECTRON_RUN_AS_NODE: "1" } });
        expect(native.nativeLaunch(start, "/b/agent.mjs", { PATH: "/none" }, "linux", () => false, { execPath: "/app/polaris", runAsNode: false }, dirs)).toEqual({ ok: false, reason: "node" });
    });

    it("types mid-session changes as the agent's own commands", () => {
        expect(native.nativeSettingsLines({ model: "openai/gpt-5", effort: "low", permissionMode: "plan" })).toEqual(["/model openai/gpt-5", "/effort low", "/config mode=plan"]);
        expect(native.nativeSettingsLines({ model: "bad model; rm", effort: "nope" })).toEqual([]);
    });

    it("registers Polaris's MCP server with the session token", () => {
        expect(native.nativeMcpConfig(start.native!)).toEqual({
            mcpServers: { polaris: { type: "http", url: "https://polaris.example.test/api/mcp", headers: { Authorization: `Bearer ${TOKEN}` } } }
        });
    });
});

class FakeTerminal implements Terminal {
    written: string[] = [];
    onData(): void {}
    onExit(): void {}
    write(data: string): void {
        this.written.push(data);
    }
    resize(): void {}
    kill(): void {}
}

function host(bundle: native.BundleAnswer | null, options: { spawnThrows?: boolean; } = {}) {
    const sent: RunnerFrame[] = [];
    const logs: string[] = [];
    const prepared: string[][] = [];
    const spawned: { file: string; args: string[]; env: Record<string, string>; }[] = [];
    const files = new Map<string, { text: string; mode?: number; }>();
    const terminal = new FakeTerminal();
    const sessions = new SessionHost({
        root: ROOT,
        platform: "linux",
        allowedFolders: () => [],
        send: (frame) => {
            sent.push(frame);
            return true;
        },
        spawnTerminal: (file, args, opts) => {
            if (options.spawnThrows) throw new Error(`spawn ${file} ${args.join(" ")} failed`);
            spawned.push({ file, args, env: opts.env });
            return terminal;
        },
        prepare: async (agents) => {
            prepared.push(agents);
            return { ok: true, env: { PATH: "/tc/bin" } };
        },
        git: async () => 0,
        exists: (file) => file === "/tc/bin/node",
        mkdir: async () => undefined,
        writeFile: async (file, text, mode) => void files.set(file, { text, mode }),
        maxSessions: 2,
        setTimer: () => undefined,
        log: (line) => logs.push(line),
        ...(bundle ? { nativeBundle: async () => bundle } : {}),
        nodeFallback: null
    });
    return { sessions, sent, logs, prepared, spawned, files, terminal };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a native session on this computer", () => {
    it("prepares only the base tools, writes its MCP registration privately, and starts the bundle in a terminal", async () => {
        const { sessions, sent, prepared, spawned, files } = host({ ok: true, file: "/b/agent.mjs" });
        sessions.handle(start);
        await settle();
        expect(prepared).toEqual([[]]);
        expect(spawned[0]).toMatchObject({ file: "/tc/bin/node", args: ["/b/agent.mjs", "--permission-mode", "acceptEdits"] });
        expect(spawned[0]!.env).toMatchObject({ POLARIS_SESSION_TOKEN: TOKEN, POLARIS_STATE_DIR: `${ROOT}/state/${SESSION_ID}` });
        expect(files.get(`${ROOT}/state/${SESSION_ID}/mcp.json`)?.mode).toBe(0o600);
        expect(sent.at(-1)).toMatchObject({ type: "session.started", sessionId: SESSION_ID });
        // No frame the runner sends carries the token.
        expect(JSON.stringify(sent)).not.toContain(TOKEN);
    });

    it("ends with the reason when the bundle does not arrive whole, never starting it", async () => {
        const { sessions, sent, spawned } = host({ ok: false, reason: "digest" });
        sessions.handle(start);
        await settle();
        expect(spawned).toEqual([]);
        expect(sent.at(-1)).toEqual({ type: "session.ended", sessionId: SESSION_ID, reason: "failed", detail: "native:digest" });
    });

    it("ends with native:launch for a start without its launch", async () => {
        const { sessions, sent } = host({ ok: true, file: "/b/agent.mjs" });
        const { native: _native, ...bare } = start;
        sessions.handle(bare);
        await settle();
        expect(sent.at(-1)).toMatchObject({ type: "session.ended", detail: "native:launch" });
    });

    it("never logs the session token when the start fails", async () => {
        const { sessions, logs, sent } = host({ ok: true, file: "/b/agent.mjs" }, { spawnThrows: true });
        sessions.handle(start);
        await settle();
        expect(logs.length).toBeGreaterThan(0);
        expect(logs.join("\n")).not.toContain(TOKEN);
        expect(JSON.stringify(sent)).not.toContain(TOKEN);
    });

    it("interrupts with Ctrl+C, as the agent's terminal expects", async () => {
        const { sessions, terminal } = host({ ok: true, file: "/b/agent.mjs" });
        sessions.handle(start);
        await settle();
        sessions.handle({ v: 1, type: "interrupt", sessionId: SESSION_ID });
        expect(terminal.written).toEqual(["\u0003"]);
    });
});

// @vitest-environment node
/**
 * The repository's memory leaves a native session after every turn, as a
 * CLI's hook script sends it on Stop: the agent starts the boot's
 * `memory-sync.sh` once its own Stop is posted, one upload at a time, and
 * never lets the upload hold the turn or fail it.
 */
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { EventEmitter } from "node:events";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withTurnEndSync, type HookPayload, type HookSink } from "@/lib/polar/native/hooks";
import { MEMORY_SYNC_FILE, memorySyncRunner, memorySyncScriptIn, type SpawnDetached } from "@/lib/polar/native/memory-sync";
import { launchSession, type LaunchConfig } from "@/lib/polar/native/launch";
import { stateDirOf } from "@/lib/polar/native/main";

const payload = (name: string) => ({ hook_event_name: name, session_id: "s", transcript_path: "/t", cwd: "/", permission_mode: "default" }) as HookPayload;

function recorder() {
    const events: string[] = [];
    const sink: HookSink = {
        event: async (event) => void events.push(event.hook_event_name),
        decide: async () => ({})
    };
    return { sink, events };
}

describe("withTurnEndSync", () => {
    it("syncs after a Stop or SessionEnd is posted, and on nothing else", async () => {
        const { sink, events } = recorder();
        const order: string[] = [];
        const wrapped = withTurnEndSync({ ...sink, event: async (event) => { await sink.event(event); order.push(`posted ${event.hook_event_name}`); } }, () => order.push("sync"));
        for (const name of ["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd", "SubagentStop"]) await wrapped.event(payload(name));
        expect(events).toEqual(["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd", "SubagentStop"]);
        expect(order.filter((line) => line === "sync")).toHaveLength(2);
        expect(order.indexOf("sync")).toBe(order.indexOf("posted Stop") + 1);
    });

    it("keeps the turn when the sync cannot start", async () => {
        const wrapped = withTurnEndSync(recorder().sink, () => {
            throw new Error("no sh");
        });
        await expect(wrapped.event(payload("Stop"))).resolves.toBeUndefined();
    });

    it("passes permission questions through untouched", async () => {
        const decision = { hookSpecificOutput: { decision: { behavior: "allow" } } };
        const wrapped = withTurnEndSync({ event: async () => undefined, decide: async () => decision }, () => undefined);
        expect(await wrapped.decide(payload("PermissionRequest"), new AbortController().signal)).toBe(decision);
    });
});

describe("memorySyncRunner", () => {
    function fakeSpawn() {
        const children: EventEmitter[] = [];
        const runs: { command: string; args: readonly string[]; options: unknown }[] = [];
        const spawn: SpawnDetached = (command, args, options) => {
            runs.push({ command, args, options });
            const child = Object.assign(new EventEmitter(), { unref: () => undefined });
            children.push(child);
            return child;
        };
        return { spawn, children, runs };
    }

    it("runs the script detached with no output, as the hook script's background upload", () => {
        const fake = fakeSpawn();
        memorySyncRunner("/state/memory-sync.sh", fake.spawn)();
        expect(fake.runs).toEqual([{ command: "sh", args: ["/state/memory-sync.sh"], options: { detached: true, stdio: "ignore" } }]);
    });

    it("runs one upload at a time and one more after it when a turn ended meanwhile", () => {
        const fake = fakeSpawn();
        const sync = memorySyncRunner("/s/memory-sync.sh", fake.spawn);
        sync();
        sync();
        sync();
        expect(fake.runs).toHaveLength(1);
        fake.children[0]!.emit("exit");
        expect(fake.runs).toHaveLength(2);
        fake.children[1]!.emit("exit");
        expect(fake.runs).toHaveLength(2);
        // A failure to start frees it the same way.
        sync();
        fake.children[2]!.emit("error");
        sync();
        expect(fake.runs).toHaveLength(4);
    });
});

describe("where the script is", () => {
    it("is the boot's file in an absolute state folder, or none", () => {
        expect(memorySyncScriptIn("/state", (file) => file === `/state/${MEMORY_SYNC_FILE}`)).toBe(`/state/${MEMORY_SYNC_FILE}`);
        expect(memorySyncScriptIn("/state", () => false)).toBeNull();
        expect(memorySyncScriptIn("relative", () => true)).toBeNull();
        expect(memorySyncScriptIn(null, () => true)).toBeNull();
        expect(stateDirOf("$HOME/.polaris/s1", "/home/a")).toBe("/home/a/.polaris/s1");
        expect(stateDirOf(undefined, "/home/a")).toBeNull();
    });
});

describe("a native turn", () => {
    let root: string;
    beforeEach(async () => {
        root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "polar-memory-sync-")));
    });
    afterEach(async () => {
        await fs.rm(root, { recursive: true, force: true });
    });

    it("starts the memory upload once its Stop is posted, every turn", async () => {
        const model = new MockLanguageModelV4({
            doGenerate: async () => ({
                content: [{ type: "text" as const, text: "done" }],
                finishReason: { unified: "stop" as const, raw: "stop" },
                usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
                warnings: []
            })
        });
        const { sink, events } = recorder();
        const synced: number[] = [];
        const config = {
            POLARIS_URL: "https://polaris.example",
            POLARIS_SESSION_ID: "s1",
            POLARIS_SESSION_TOKEN: "t".repeat(20),
            POLARIS_MODEL: "openai/gpt-test",
            POLARIS_WORKDIR: root,
            POLARIS_PLACE: "container"
        } as LaunchConfig;
        const session = launchSession(
            { ...config, POLARIS_TRANSCRIPT: path.join(root, "t.jsonl") },
            { hooks: sink, writeTranscript: () => undefined, afterTurn: () => void synced.push(events.length) }
        );
        session.setModel(model, "openai/gpt-test");
        await session.turn("one", new AbortController().signal);
        await session.turn("two", new AbortController().signal);
        expect(synced).toHaveLength(2);
        // Each upload starts right after that turn's Stop went out.
        expect(events[synced[0]! - 1]).toBe("Stop");
        expect(events[synced[1]! - 1]).toBe("Stop");
    });
});

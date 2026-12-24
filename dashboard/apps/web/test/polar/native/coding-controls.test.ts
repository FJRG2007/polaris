import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { MockLanguageModelV4 } from "ai/test";
import { NativeSession } from "@/lib/polar/native/engine";
import { readSteerFolder } from "@/lib/polar/native/main";
import { nodeWorkspace } from "@/lib/polar/native/workspace";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HookPayload, HookSink } from "@/lib/polar/native/hooks";
import { LoopGuard, LOOP_REPEATS } from "@/lib/polar/native/loop-guard";
import { fileCheckpointStore } from "@/lib/polar/native/checkpoint-store";
import { hookDecision, keptHunks } from "@/lib/agents/session-permissions";
import { findRewindPoint, rewindCommand, rewindRef } from "@/lib/polar/code-rewind";
import { applyHunks, hunkDiffOf, partialInput, splitHunks } from "@/lib/polar/hunks";
import { CONTINUE_PROMPT, loopText, stepLimitText, turnStop } from "@/lib/polar/turn-stops";

const USAGE = {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 5, text: 5, reasoning: 0 }
};

type Step = { text?: string; calls?: { name: string; input: unknown }[] };

function scripted(steps: Step[], onCall?: (at: number) => void) {
    let at = 0;
    const prompts: unknown[] = [];
    const model = new MockLanguageModelV4({
        doGenerate: async (options) => {
            prompts.push(options.prompt);
            onCall?.(at);
            const step = steps[at++] ?? { text: "Done." };
            const calls = step.calls ?? [];
            return {
                content: [
                    ...(step.text ? [{ type: "text" as const, text: step.text }] : []),
                    ...calls.map((call, index) => ({
                        type: "tool-call" as const,
                        toolCallId: `call-${at}-${index}`,
                        toolName: call.name,
                        input: JSON.stringify(call.input)
                    }))
                ],
                finishReason: calls.length ? { unified: "tool-calls" as const, raw: "tool_use" } : { unified: "stop" as const, raw: "stop" },
                usage: USAGE,
                warnings: []
            };
        }
    });
    return { model, prompts };
}

function sinkWith(decide: (payload: HookPayload) => Record<string, unknown>): { sink: HookSink; asked: HookPayload[] } {
    const asked: HookPayload[] = [];
    return {
        asked,
        sink: {
            event: async () => undefined,
            decide: async (payload) => {
                asked.push(payload);
                return decide(payload);
            }
        }
    };
}

const allow = { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };

let root: string;
let lines: string[];

beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "polar-controls-")));
    lines = [];
});
afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

function session(model: MockLanguageModelV4, sink: HookSink, extra: Partial<ConstructorParameters<typeof NativeSession>[0]> = {}) {
    return new NativeSession({
        sessionId: "s-1",
        ws: nodeWorkspace(root),
        model,
        modelName: "test/model",
        hooks: sink,
        writeTranscript: (line) => lines.push(line),
        transcriptPath: path.join(root, ".transcript.jsonl"),
        environment: { platform: "linux", shell: "sh", branch: null, repository: null, place: "container", date: "2026-12-10", memory: [] },
        mode: "bypassPermissions",
        ...extra
    });
}

describe("hunks", () => {
    const before = "a\nb\nc\nd\ne\nf\ng\nh\n";
    const after = "a\nB\nc\nd\ne\nf\nG\nh\nI\n";

    it("splits every run of changed lines, in order", () => {
        const hunks = splitHunks(before, after);
        expect(hunks.map((hunk) => [hunk.removed, hunk.added])).toEqual([
            [["b"], ["B"]],
            [["g"], ["G"]],
            [[], ["I"]]
        ]);
        expect(hunks[1]!.oldStart).toBe(7);
    });

    it("applies only the kept hunks; all is the new text, none the old", () => {
        expect(applyHunks(before, after, new Set([0, 1, 2]))).toBe(after);
        expect(applyHunks(before, after, new Set())).toBe(before);
        expect(applyHunks(before, after, new Set([1]))).toBe("a\nb\nc\nd\ne\nf\nG\nh\n");
    });

    it("keeps CRLF line endings and a missing last newline", () => {
        const crlf = "one\r\ntwo\r\nthree\r\n";
        const next = "one\r\nTWO\r\nthree\r\nfour\r\n";
        expect(applyHunks(crlf, next, new Set([0]))).toBe("one\r\nTWO\r\nthree\r\n");
        expect(applyHunks("a\nb", "a\nB", new Set([0]))).toBe("a\nB");
        expect(applyHunks(crlf, next, new Set([0, 1]))).toBe(next);
    });

    it("offers a Write hunk by hunk only with the file it replaces, and an Edit with its strings", () => {
        expect(hunkDiffOf("Write", { file_path: "/w/a.txt", content: after }, before)?.before).toBe(before);
        expect(hunkDiffOf("Write", { file_path: "/w/a.txt", content: after }, undefined)).toBeNull();
        expect(hunkDiffOf("Edit", { file_path: "/w/a.txt", old_string: before, new_string: after }, undefined)).not.toBeNull();
        // One hunk is answered whole: nothing to pick.
        expect(hunkDiffOf("Edit", { file_path: "/w/a.txt", old_string: "x", new_string: "y" }, undefined)).toBeNull();
        expect(hunkDiffOf("Bash", { command: "ls" }, undefined)).toBeNull();
    });

    it("turns kept hunks into the input the tool runs with, and says so", () => {
        const partial = partialInput("Edit", { file_path: "/w/a.txt", old_string: before, new_string: after }, undefined, [0]);
        expect(partial?.input.new_string).toBe("a\nB\nc\nd\ne\nf\ng\nh\n");
        expect(partial?.note).toContain("kept 1 of the 3 changes");
        expect(partialInput("Edit", { file_path: "/w/a.txt", old_string: before, new_string: after }, undefined, [0, 1, 2])).toBeNull();
    });

    it("answers the hook with the changed input only for a partial allow", () => {
        const partial = { input: { file_path: "/w", content: "x" }, note: "kept" };
        expect(hookDecision("allow", "Write", null, null, partial)).toEqual({
            hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow", updatedInput: partial.input, message: "kept" } }
        });
        expect(hookDecision("deny", "Write", null, null, partial)).toMatchObject({ hookSpecificOutput: { decision: { behavior: "deny" } } });
        expect(keptHunks({ keptHunks: [0, 2] })).toEqual([0, 2]);
        expect(keptHunks({ keptHunks: [-1] })).toBeNull();
        expect(keptHunks(null)).toBeNull();
    });
});

describe("staged edit in ask mode", () => {
    it("writes only the hunks the person kept, and tells the model", async () => {
        const file = path.join(root, "notes.txt");
        await fs.writeFile(file, "a\nb\nc\nd\ne\nf\ng\nh\n");
        const content = "a\nB\nc\nd\ne\nf\nG\nh\n";
        const { model, prompts } = scripted([
            { calls: [{ name: "Read", input: { file_path: file } }] },
            { calls: [{ name: "Write", input: { file_path: file, content } }] },
            { text: "Done." }
        ]);
        const { sink, asked } = sinkWith((payload) => {
            const kept = partialInput("Write", payload.tool_input as Record<string, unknown>, payload.file_before, [1]);
            return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow", updatedInput: kept!.input, message: kept!.note } } };
        });
        const native = session(model, sink, { mode: "default" });
        await native.turn("Edit the notes", new AbortController().signal);
        expect(asked[0]?.file_before).toBe("a\nb\nc\nd\ne\nf\ng\nh\n");
        expect(await fs.readFile(file, "utf8")).toBe("a\nb\nc\nd\ne\nf\nG\nh\n");
        expect(JSON.stringify(prompts.at(-1))).toContain("kept 1 of the 2 changes");
    });

    it("plan mode changes nothing", async () => {
        const file = path.join(root, "plan.txt");
        const { model } = scripted([{ calls: [{ name: "Write", input: { file_path: file, content: "x" } }] }, { text: "Planned." }]);
        const native = session(model, sinkWith(() => allow).sink, { mode: "plan" });
        await native.turn("Plan it", new AbortController().signal);
        await expect(fs.stat(file)).rejects.toThrow();
    });
});

describe("loop guard", () => {
    it("stops on the third identical call in a row, in any key order", () => {
        const guard = new LoopGuard();
        expect(guard.record("Read", { file_path: "a", limit: 5 })).toBeNull();
        expect(guard.record("Read", { limit: 5, file_path: "a" })).toBeNull();
        expect(guard.record("Read", { file_path: "a", limit: 5 })).toBe(loopText("Read", LOOP_REPEATS));
    });

    it("resets on a different call, and never counts polling tools", () => {
        const guard = new LoopGuard();
        guard.record("Read", { file_path: "a" });
        guard.record("Read", { file_path: "a" });
        expect(guard.record("Read", { file_path: "b" })).toBeNull();
        for (let index = 0; index < 5; index++) expect(guard.record("BashOutput", { bash_id: "1" })).toBeNull();
    });

    it("ends the turn with a readable reason the thread offers Continue on", async () => {
        const file = path.join(root, "same.txt");
        await fs.writeFile(file, "same\n");
        const read = { name: "Read", input: { file_path: file } };
        const { model } = scripted([{ calls: [read] }, { calls: [read] }, { calls: [read] }, { text: "never" }]);
        const native = session(model, sinkWith(() => allow).sink);
        const result = await native.turn("Look", new AbortController().signal);
        expect(result.loop).toBe(loopText("Read", 3));
        expect(result.steps).toBe(3);
        expect(lines.some((line) => line.includes(loopText("Read", 3)))).toBe(true);
        expect(turnStop(`Looking.\n\n${loopText("Read", 3)}`)).toBe("loop");
        // The conversation stays well formed: every call has a result.
        const history = native.history();
        expect(history.filter((message) => message.role === "tool")).toHaveLength(3);
    });
});

describe("step limit", () => {
    it("says why it stopped where the thread reads it, so Continue resumes", async () => {
        const file = path.join(root, "x.txt");
        await fs.writeFile(file, "x\n");
        const { model } = scripted([
            { calls: [{ name: "Read", input: { file_path: file, offset: 1 } }] },
            { calls: [{ name: "Read", input: { file_path: file, offset: 2 } }] }
        ]);
        const native = session(model, sinkWith(() => allow).sink, { maxSteps: 2 });
        const result = await native.turn("Go", new AbortController().signal);
        expect(result.stepLimit).toBe(true);
        expect(lines.some((line) => line.includes(stepLimitText(2)))).toBe(true);
        expect(turnStop(`Some answer.\n\n${stepLimitText(2)}`)).toBe("steps");
        expect(turnStop("All done.")).toBeNull();
        expect(CONTINUE_PROMPT.length).toBeGreaterThan(0);
    });
});

describe("steer", () => {
    it("hands a message into the running turn at its next step", async () => {
        const file = path.join(root, "s.txt");
        await fs.writeFile(file, "s\n");
        let native: NativeSession | null = null;
        const { model, prompts } = scripted([{ calls: [{ name: "Read", input: { file_path: file } }] }, { text: "Done." }], (at) => {
            if (at === 0) expect(native!.steer("Also check the tests.")).toBe(true);
        });
        native = session(model, sinkWith(() => allow).sink);
        await native.turn("Look", new AbortController().signal);
        expect(JSON.stringify(prompts[1])).toContain("Also check the tests.");
        expect(native.steer("late")).toBe(false);
    });

    it("reads the runner's steer folder oldest first and empties it", async () => {
        const dir = path.join(root, "steer");
        await fs.mkdir(dir);
        await fs.writeFile(path.join(dir, "2"), "second");
        await fs.writeFile(path.join(dir, "1"), "first");
        await fs.writeFile(path.join(dir, ".3"), "half written");
        expect(readSteerFolder(dir)).toBe("first\n\nsecond");
        expect(readSteerFolder(dir)).toBeNull();
        expect(readSteerFolder(path.join(root, "none"))).toBeNull();
    });
});

describe("rewind", () => {
    it("names a turn by its prompt, the newest occurrence first", () => {
        const prompts = ["fix it", "add tests", "fix it"];
        expect(findRewindPoint(prompts, rewindRef("fix it"))).toBe(2);
        expect(findRewindPoint(prompts, rewindRef("fix it", 2))).toBe(0);
        expect(findRewindPoint(prompts, rewindRef("fix  it\n"))).toBe(2);
        expect(findRewindPoint(prompts, rewindRef("never said"))).toBeNull();
        expect(rewindCommand("add tests")).toMatch(/^\/rewind #[0-9a-f]{8} code$/);
    });

    it("keeps checkpoints on disk, so a later process puts the files back", async () => {
        const file = path.join(root, "app.ts");
        await fs.writeFile(file, "one\n");
        const store = fileCheckpointStore(path.join(root, ".checkpoints"));
        const first = scripted([
            { calls: [{ name: "Read", input: { file_path: file } }] },
            { calls: [{ name: "Write", input: { file_path: file, content: "two\n" } }] },
            { text: "Done." }
        ]);
        await session(first.model, sinkWith(() => allow).sink, { checkpointStore: store }).turn("Change it", new AbortController().signal);
        expect(await fs.readFile(file, "utf8")).toBe("two\n");

        // A new process, as the runner starts for each prompt.
        const later = session(scripted([]).model, sinkWith(() => allow).sink, { checkpointStore: fileCheckpointStore(path.join(root, ".checkpoints")) });
        const points = later.rewindPoints();
        const index = findRewindPoint(points.map((point) => point.prompt), rewindRef("Change it"));
        expect(index).toBe(0);
        const result = await later.rewind(index!, { code: true, conversation: false });
        expect(result.restored).toEqual([file]);
        expect(await fs.readFile(file, "utf8")).toBe("one\n");
    });
});

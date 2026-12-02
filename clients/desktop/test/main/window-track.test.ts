import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { WindowState } from "@/shared/share-target";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { trackScript, trackWindow, TRACK_SOURCE } from "@/main/window-track";

function fakeChild() {
    const emitter = new EventEmitter();
    const stdout = new PassThrough();
    Object.assign(emitter, { stdout, stdin: new PassThrough(), stderr: new PassThrough(), exitCode: null, kill: vi.fn(() => true) });
    return { child: emitter as unknown as ChildProcessWithoutNullStreams, stdout, emitter };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("following another program's window", () => {
    it("builds a script with numbers only and a reader with no single quote", () => {
        expect(TRACK_SOURCE.includes("'")).toBe(false);
        expect(trackScript(132456, 4242)).toMatch(/::Run\(132456, 4242\)$/);
        expect(() => trackWindow(Number.NaN, () => undefined, () => fakeChild().child)).toThrow();
        expect(() => trackWindow(-1, () => undefined, () => fakeChild().child)).toThrow();
    });

    it("hands each reading over, and reports the window gone when the reader ends", async () => {
        const fake = fakeChild();
        const seen: WindowState[] = [];
        trackWindow(132456, (state) => seen.push(state), () => fake.child);
        fake.stdout.write("s 0 0 800 600\nnoise\nh\n");
        await tick();
        fake.emitter.emit("exit", 0);
        expect(seen).toEqual([{ state: "shown", rect: { x: 0, y: 0, width: 800, height: 600 } }, { state: "hidden" }, { state: "gone" }]);
    });

    it("stops the reader and says nothing more once stopped", async () => {
        const fake = fakeChild();
        const seen: WindowState[] = [];
        const tracker = trackWindow(1, (state) => seen.push(state), () => fake.child);
        tracker.stop();
        fake.stdout.write("h\n");
        await tick();
        fake.emitter.emit("exit", 0);
        expect(seen).toEqual([]);
        expect(fake.child.kill).toHaveBeenCalled();
    });
});

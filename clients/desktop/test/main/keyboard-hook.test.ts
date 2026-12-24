import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { CapturedKey } from "@/shared/keyboard-capture";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { hookScript, keptChords, startKeyboardHook, HOOK_SOURCE } from "@/main/keyboard-hook";

function fakeChild() {
    const emitter = new EventEmitter();
    const stdout = new PassThrough();
    const stdin = new PassThrough();
    const written: string[] = [];
    stdin.on("data", (chunk: Buffer) => written.push(chunk.toString()));
    Object.assign(emitter, { stdout, stdin, stderr: new PassThrough(), exitCode: null, kill: vi.fn(() => true) });
    return { child: emitter as unknown as ChildProcessWithoutNullStreams, stdout, emitter, written };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function handlers() {
    const keys: CapturedKey[] = [];
    return { keys, onKey: (key: CapturedKey) => keys.push(key), onRelease: vi.fn(), onExit: vi.fn(), onFailed: vi.fn() };
}

describe("the Windows keyboard hook helper", () => {
    it("embeds a hook source with no single quote, run with no argument", () => {
        expect(HOOK_SOURCE.includes("'")).toBe(false);
        expect(hookScript()).toMatch(/::Run\(\)$/);
        expect(HOOK_SOURCE).toContain("SetWindowsHookEx(13,");
    });

    it("sends on and off, and refuses anything that is not a window handle", async () => {
        const fake = fakeChild();
        const hook = startKeyboardHook(handlers(), () => fake.child);
        hook.on("132456");
        hook.off();
        for (const bad of ["0", "", "-1", "12 34", "1\noff", "abc"]) expect(() => hook.on(bad)).toThrow();
        await tick();
        expect(fake.written.join("")).toBe("on 132456\noff\n");
    });

    it("leaves the app's own held chords to the system instead of the session", () => {
        // The launcher's Alt+Space and a call key on Ctrl+Shift+Esc are this app's; Alt+F4 belongs to nobody here.
        const held = new Set(["Alt+Space", "CommandOrControl+Shift+Esc"]);
        const kept = keptChords((accelerator) => held.has(accelerator));
        expect(kept).toEqual([(2 << 8) | 0x20, (5 << 8) | 0x1b]);
        expect(keptChords(() => false)).toEqual([]);
        expect(HOOK_SOURCE).toContain("if(take&&!win&&Kept(");
    });

    it("sends the kept chords, dropping anything that is not one", async () => {
        const fake = fakeChild();
        const hook = startKeyboardHook(handlers(), () => fake.child);
        hook.keep([544, 1307, -1, 2048, 1.5, Number.NaN]);
        hook.keep([]);
        await tick();
        expect(fake.written.join("")).toBe("keep 544,1307\nkeep\n");
    });

    it("hands over keys, the release and a refused hook, and ignores noise", async () => {
        const fake = fakeChild();
        const seen = handlers();
        startKeyboardHook(seen, () => fake.child);
        fake.stdout.write("ready\nd 91 91 1\nnoise\nu 91 91 129\nrelease\nfailed\n");
        await tick();
        expect(seen.keys).toEqual([{ code: "MetaLeft", down: true }, { code: "MetaLeft", down: false }]);
        expect(seen.onRelease).toHaveBeenCalledTimes(1);
        expect(seen.onFailed).toHaveBeenCalledTimes(1);
        fake.emitter.emit("exit", 1);
        expect(seen.onExit).toHaveBeenCalledTimes(1);
    });

    it("once stopped, kills the helper and says nothing more", async () => {
        const fake = fakeChild();
        const seen = handlers();
        const hook = startKeyboardHook(seen, () => fake.child);
        hook.stop();
        hook.on("1");
        fake.stdout.write("d 91 91 1\n");
        await tick();
        fake.emitter.emit("exit", 0);
        expect(seen.keys).toEqual([]);
        expect(seen.onExit).not.toHaveBeenCalled();
        expect(fake.child.kill).toHaveBeenCalled();
        expect(fake.written).toEqual([]);
    });
});

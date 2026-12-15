/**
 * BUG-0398: a browser start Windows refused (`spawn EPERM`) is tried once more
 * from a sure folder with a fresh environment, and only then given up on.
 */

import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const spawn = vi.fn();
vi.mock("node:child_process", () => ({ spawn: (...args: unknown[]) => spawn(...args) }));
vi.mock("node:fs", async (original) => ({ ...(await original<typeof import("node:fs")>()), existsSync: () => true }));

const { launchDetached } = await import("../../src/main/default-browser");

/** A child that is refused, or that starts and hands the link over. */
function child(refused: boolean) {
    const process = Object.assign(new EventEmitter(), { unref: () => undefined });
    setImmediate(() => {
        if (refused) process.emit("error", Object.assign(new Error("spawn EPERM"), { code: "EPERM" }));
        else {
            process.emit("spawn");
            process.emit("exit", 0);
        }
    });
    return process;
}

describe("a refused browser start", () => {
    beforeEach(() => spawn.mockReset());

    it("is tried once more with a fresh environment, and opens the link then", async () => {
        spawn.mockImplementationOnce(() => child(true)).mockImplementationOnce(() => child(false));
        const env = { SystemRoot: "C:\\Windows", Path: "C:\\Windows\\System32", ELECTRON_RUN_AS_NODE: "1", CUSTOM: "x" };
        await expect(launchDetached("C:\\Browser\\browser.exe", ["https://a.example"], 1_000, env)).resolves.toBeUndefined();
        expect(spawn).toHaveBeenCalledTimes(2);
        const [first, second] = spawn.mock.calls.map((call) => call[2] as { cwd: string; env: NodeJS.ProcessEnv; });
        expect(first?.env).toHaveProperty("CUSTOM");
        expect(second?.env).not.toHaveProperty("CUSTOM");
        expect(second?.cwd).toBeTruthy();
    });

    it("rejects with the refusal when the second start is refused too", async () => {
        spawn.mockImplementationOnce(() => child(true)).mockImplementationOnce(() => child(true));
        await expect(launchDetached("C:\\Browser\\browser.exe", ["https://a.example"], 1_000, {})).rejects.toThrow(/EPERM/);
        expect(spawn).toHaveBeenCalledTimes(2);
    });

    it("does not try again when the browser started and turned the link down", async () => {
        spawn.mockImplementation(() => {
            const process = Object.assign(new EventEmitter(), { unref: () => undefined });
            setImmediate(() => process.emit("exit", 1));
            return process;
        });
        await expect(launchDetached("C:\\Browser\\browser.exe", ["https://a.example"], 1_000, {})).rejects.toThrow(/code 1/);
        expect(spawn).toHaveBeenCalledTimes(1);
    });
});

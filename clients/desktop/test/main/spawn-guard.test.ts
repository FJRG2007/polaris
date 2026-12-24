/**
 * Starting other programs when Windows says no (BUG-0398): which errors are a
 * refusal, what the second try starts with, and that a refusal is said once.
 */

import { describe, expect, it, vi } from "vitest";
import { childCwd, freshEnvironment, onSpawnDenied, reportDenied, reportWorking, spawnDenied } from "@/main/spawn-guard";

describe("a refused start", () => {
    it("is told apart from a missing program or a failed run", () => {
        expect(spawnDenied(Object.assign(new Error("spawn EPERM"), { code: "EPERM" }))).toBe(true);
        expect(spawnDenied(Object.assign(new Error("spawn EACCES"), { code: "EACCES" }))).toBe(true);
        expect(spawnDenied(new Error("Failed to open: Access is denied. (0x5)"))).toBe(true);
        expect(spawnDenied(Object.assign(new Error("spawn x ENOENT"), { code: "ENOENT" }))).toBe(false);
        expect(spawnDenied(new Error("brave.exe exited with code 1"))).toBe(false);
        expect(spawnDenied("EPERM")).toBe(false);
        expect(spawnDenied(null)).toBe(false);
    });

    it("is tried again with only what a Windows program needs, the system folders first on the path", () => {
        const fresh = freshEnvironment(
            {
                SystemRoot: "C:\\Windows",
                Path: "C:\\Tools;C:\\Windows\\System32",
                TEMP: "C:\\Temp",
                ELECTRON_RUN_AS_NODE: "1",
                NODE_OPTIONS: "--inspect",
                CHROME_CRASHPAD_PIPE_NAME: "x"
            },
            "win32"
        );
        expect(Object.keys(fresh).sort()).toEqual(["Path", "SystemRoot", "TEMP"]);
        expect(fresh.Path).toBe("C:\\Windows;C:\\Windows\\System32\\WindowsPowerShell\\v1.0;C:\\Tools;C:\\Windows\\System32");
    });

    it("keeps a path that is spelled PATH as one variable", () => {
        const fresh = freshEnvironment({ PATH: "/usr/bin", HOME: "/home/x", ELECTRON_NO_ATTACH_CONSOLE: "1" }, "linux");
        expect(fresh).toEqual({ PATH: "/usr/bin", HOME: "/home/x" });
    });

    it("starts children in a folder that exists, never the app's version folder", () => {
        expect(childCwd({}, () => true)).not.toMatch(/app-\d/);
        expect(childCwd({ SystemRoot: "C:\\Windows" }, () => false)).toBe("C:\\Windows");
    });

    it("is said once per stretch, and again after it worked in between", () => {
        const heard = vi.fn();
        const stop = onSpawnDenied(heard);
        reportDenied("games");
        reportDenied("games");
        expect(heard).toHaveBeenCalledTimes(1);
        reportWorking("games");
        reportDenied("games");
        expect(heard).toHaveBeenCalledTimes(2);
        reportWorking("games");
        stop();
    });
});

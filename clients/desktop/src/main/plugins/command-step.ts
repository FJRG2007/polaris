/**
 * A custom action's `command` step: the command line the person typed, read by
 * the system's shell or by PowerShell. This is the one step that goes through
 * a shell on purpose, so the line is handed over whole and nothing of ours is
 * spliced into it; the confirmation before its first run shows it as typed.
 *
 * - Windows, system: `cmd.exe /d /s /c "<line>"`, the way Node's own `shell`
 *   option builds it (verbatim, so cmd sees the line exactly).
 * - PowerShell: `-EncodedCommand` (UTF-16LE base64), so no quoting rule of
 *   either side can change what runs. `powershell.exe` on Windows, `pwsh`
 *   elsewhere.
 * - Elsewhere, system: `/bin/sh -c <line>`.
 *
 * The step waits for the command for up to `COMMAND_WAIT_MS`, so a step after
 * it sees what it did; a command still running then is left running and
 * counts as done. A command shown in its own window counts as done once it
 * starts: the person is in front of it.
 */

import { spawn, type SpawnOptions } from "node:child_process";
import type { DeviceActionStep } from "@polaris/core/device-plugins";

export const COMMAND_WAIT_MS = 10_000;

type CommandStep = Extract<DeviceActionStep, { kind: "command" }>;

/** The program, arguments and options that run `step` on `platform`. */
export function commandSpawn(step: CommandStep, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { file: string; args: string[]; options: SpawnOptions } {
    const windows = platform === "win32";
    const options: SpawnOptions = { stdio: "ignore", windowsHide: !step.window, detached: windows && step.window };
    if (step.shell === "powershell") {
        const encoded = Buffer.from(step.line, "utf16le").toString("base64");
        return { file: windows ? "powershell.exe" : "pwsh", args: ["-NoProfile", "-EncodedCommand", encoded], options };
    }
    if (windows) return { file: env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${step.line}"`], options: { ...options, windowsVerbatimArguments: true } };
    return { file: "/bin/sh", args: ["-c", step.line], options };
}

/** Runs `step`; true when it started and did not exit with a failure within the wait. */
export function runCommand(step: CommandStep, wait = COMMAND_WAIT_MS): Promise<boolean> {
    const { file, args, options } = commandSpawn(step);
    return new Promise((done) => {
        let settled = false;
        const settle = (ok: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            done(ok);
        };
        let child: ReturnType<typeof spawn>;
        try {
            // Hidden unless the step asked for its window (`commandSpawn`).
            child = spawn(file, args, { ...options, windowsHide: options.windowsHide ?? true });
        } catch {
            return done(false);
        }
        const timer = setTimeout(() => {
            child.unref();
            settle(true);
        }, wait);
        child.once("error", () => settle(false));
        child.once("spawn", () => {
            if (step.window) {
                child.unref();
                settle(true);
            }
        });
        child.once("exit", (code) => settle(code === 0));
    });
}

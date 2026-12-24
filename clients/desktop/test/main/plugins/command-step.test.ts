import { describe, expect, it } from "vitest";
import { commandSpawn } from "@/main/plugins/command-step";

describe("a command step", () => {
    const step = (line: string, shell: "system" | "powershell" = "system", window = false) => ({ kind: "command" as const, line, shell, window });

    it("hands the line whole to cmd.exe on Windows, verbatim and hidden", () => {
        const spawn = commandSpawn(step('echo "a & b" > out.txt'), "win32", { ComSpec: "C:\\Windows\\System32\\cmd.exe" });
        expect(spawn.file).toBe("C:\\Windows\\System32\\cmd.exe");
        expect(spawn.args).toEqual(["/d", "/s", "/c", '"echo "a & b" > out.txt"']);
        expect(spawn.options).toMatchObject({ windowsVerbatimArguments: true, windowsHide: true, detached: false });
    });

    it("gives a command shown in a window its own console", () => {
        expect(commandSpawn(step("ping localhost", "system", true), "win32", {}).options).toMatchObject({ windowsHide: false, detached: true });
    });

    it("encodes a PowerShell command so no quoting can change it", () => {
        const line = `Write-Output 'it''s "quoted" $env:USERNAME'`;
        const spawn = commandSpawn(step(line, "powershell"), "win32", {});
        expect(spawn.file).toBe("powershell.exe");
        expect(spawn.args.slice(0, 2)).toEqual(["-NoProfile", "-EncodedCommand"]);
        expect(Buffer.from(spawn.args[2]!, "base64").toString("utf16le")).toBe(line);
        expect(commandSpawn(step(line, "powershell"), "linux", {}).file).toBe("pwsh");
    });

    it("uses /bin/sh elsewhere", () => {
        expect(commandSpawn(step("ls -la | wc -l"), "darwin", {})).toMatchObject({ file: "/bin/sh", args: ["-c", "ls -la | wc -l"] });
    });
});

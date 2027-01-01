import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { stopPortScript } from "@/lib/agents/port-stop";

const run = (port: number) =>
    spawnSync("sh", ["-s"], { windowsHide: true, input: stopPortScript(port), encoding: "utf8" }).stdout.trim();

/** It reads /proc, which only Linux has; sessions run on Linux. */
describe.runIf(existsSync("/proc/net/tcp"))("stopping what holds a port", () => {
    it("ends the process that listens on it, and says when none does", async () => {
        const server = spawn(process.execPath, [
            "-e",
            "const s=require('node:net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port))"
        ], { windowsHide: true });
        const ended = new Promise((resolve) => server.once("exit", resolve));
        try {
            const port = await new Promise<number>((resolve) =>
                server.stdout.once("data", (data) => resolve(Number(String(data).trim())))
            );
            expect(run(port)).toBe("stopped");
            await ended;
            expect(run(port)).toBe("none");
        } finally {
            server.kill("SIGKILL");
        }
    });
});

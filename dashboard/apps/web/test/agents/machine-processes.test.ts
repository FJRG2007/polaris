/** Reading a machine's processes, and stopping only the one that was named. */

import { describe, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";

vi.mock("@/lib/agents/machine/pause", () => ({ machineTarget: async () => null }));
vi.mock("@/lib/agents/machine/engine", () => ({ inspectMachine: async () => null }));
vi.mock("@/lib/agents/session-exec", () => ({ runStaged: async () => ({ output: "" }) }));
vi.mock("@/lib/agents/session-ports", () => ({ withContainerPorts: async () => null }));

import { LIST_SCRIPT, readProcesses, stopScript } from "@/lib/agents/machine/processes";
import { readRuns } from "@/lib/agents/session-runs";

const sh = (script: string) => spawnSync("sh", ["-c", script], { windowsHide: true, encoding: "utf8" }).stdout;

describe("the processes of a machine", () => {
    it("reads the rows and the count ended for lack of memory", () => {
        expect(readProcesses("oom 2\nproc 12 1 900 2048 node server.js --port 3000\nnoise")).toEqual(
            {
                outOfMemory: 2,
                processes: [
                    {
                        pid: 12,
                        parent: 1,
                        started: "900",
                        memoryBytes: 2048 * 1024,
                        command: "node server.js --port 3000"
                    }
                ]
            }
        );
        expect(readProcesses("oom \n").outOfMemory).toBeNull();
    });

    it("refuses what does not name a process, and the first one", () => {
        expect(() => stopScript(1, "5")).toThrow();
        expect(() => stopScript(40, "5; rm -rf /")).toThrow();
    });

    it.skipIf(process.platform !== "linux")("stops the one named and no other", async () => {
        const child = spawn("sleep", ["60"], { windowsHide: true });
        const ended = new Promise((resolve) => child.once("exit", resolve));
        try {
            const row = readProcesses(sh(LIST_SCRIPT)).processes.find((p) => p.pid === child.pid);
            // A busy machine has more than a read carries; the row is then not in it.
            const started =
                row?.started ?? sh(`s=$(cat /proc/${child.pid}/stat); set -- \${s##*") "}; echo \${20}`).trim();
            expect(sh(stopScript(child.pid!, "1"))).toContain("gone");
            expect(child.exitCode).toBeNull();
            expect(sh(stopScript(child.pid!, started))).toContain("done");
            await ended;
        } finally {
            child.kill("SIGKILL");
        }
    });
});

describe("the commands a program ran", () => {
    it("reads each with its exit code, and one still going without", () => {
        const b64 = (text: string) => Buffer.from(text).toString("base64");
        const id = "a".repeat(24);
        expect(readRuns(`${id} 2 ${b64("npm test")}\n${id} - ${b64("sleep 9")}\nnoise`)).toEqual([
            { id, exitCode: 2, command: "npm test" },
            { id, exitCode: null, command: "sleep 9" }
        ]);
    });
});

/** The machine's pure rules: its size, what counts as busy, and what a saved
 *  machine on a pool server is allowed to carry. */

import { describe, expect, it } from "vitest";
import { readBusy } from "@/lib/agents/machine/busy";
import { idleFor } from "@/lib/agents/machine/pause";
import { runningSeconds } from "@/lib/agents/machine/view";
import { resolveShape, sizeSchema } from "@/lib/agents/machine/size";
import { commitCommand, parseStatsLine, readInspect, readStats } from "@/lib/agents/machine/engine";

const ceiling = { cpus: 2, memoryMb: 4096 };

describe("machine size", () => {
    it("takes the session's choice, then the environment's, then the ceiling", () => {
        const small = { size: "small", cpus: null, memoryMb: null };
        const typed = { size: "custom", cpus: 1.5, memoryMb: 1024 };
        expect(resolveShape(typed, small, ceiling)).toEqual({ cpus: 1.5, memoryMb: 1024 });
        expect(resolveShape(null, small, ceiling)).toEqual({ cpus: 1, memoryMb: 2048 });
        expect(resolveShape({ size: "", cpus: null, memoryMb: null }, null, ceiling)).toEqual(ceiling);
    });

    it("never goes above what the administrator allows", () => {
        expect(resolveShape({ size: "large", cpus: null, memoryMb: null }, null, ceiling)).toEqual(ceiling);
        expect(resolveShape({ size: "custom", cpus: 64, memoryMb: 999_999 }, null, ceiling)).toEqual(ceiling);
    });

    it("refuses a custom size without both numbers", () => {
        expect(sizeSchema.safeParse({ size: "custom", cpus: 1, memoryMb: null }).success).toBe(false);
        expect(sizeSchema.safeParse({ size: "medium" }).success).toBe(true);
    });
});

describe("what keeps a machine from pausing", () => {
    const boot = ["self 900", "proc 1 0 sh -c boot script", "proc 40 1 sh -c boot script", "proc 900 0 sh -c probe"];

    it("is nothing for a machine whose agent sits at its prompt", () => {
        const idle = [...boot, "pane 50", "proc 50 7 bash", "proc 60 50 claude", "proc 61 60 node mcp-server"];
        expect(readBusy(idle.join("\n"))).toBeNull();
    });

    it("is a command the agent left running", () => {
        const busy = [...boot, "pane 50", "proc 50 7 claude", "proc 70 50 /bin/bash -c npm run dev"];
        expect(readBusy(busy.join("\n"))).toBe("background");
    });

    it("does not count a tool server started through a shell", () => {
        const idle = [...boot, "pane 50", "proc 50 7 claude", "proc 70 50 sh -c mcp-server-files"];
        expect(readBusy(idle.join("\n"))).toBeNull();
    });

    it("is somebody watching the terminal", () => {
        expect(readBusy([...boot, "client 123"].join("\n"))).toBe("terminal");
    });

    it("does not count the probe itself", () => {
        expect(readBusy([...boot, "proc 901 900 sed", "proc 902 901 sh -c x"].join("\n"))).toBeNull();
    });
});

describe("a saved machine on a server", () => {
    it("carries none of the session's variables", () => {
        const command = commitCommand(
            "polaris-agent-1",
            "polaris-session-saved:abc",
            ["PATH=/x:/usr/bin", "GITHUB_TOKEN=ghp_secret", "API_KEY=k=v", "NODE_VERSION=22"],
            ["PATH=/usr/bin", "NODE_VERSION=22"]
        );
        expect(command).not.toContain("ghp_secret");
        expect(command).not.toContain("k=v");
        expect(command).toContain(`'ENV GITHUB_TOKEN=""'`);
        expect(command).toContain(`'ENV PATH="/usr/bin"'`);
        expect(command).toContain("CMD [");
    });

    it("refuses rather than let a variable through unnamed", () => {
        expect(() => commitCommand("a", "b", ["BAD NAME=1"], [])).toThrow();
    });
});

describe("what the panel reads", () => {
    it("reads the engine's description", () => {
        const seen = readInspect({
            State: { Running: true, Paused: true, StartedAt: "2027-01-01T00:00:00Z" },
            HostConfig: { NanoCpus: 2e9, Memory: 4 * 1024 ** 3 },
            SizeRw: 10
        });
        expect(seen).toMatchObject({ state: "paused", cpus: 2, memoryMb: 4096, writableBytes: 10 });
    });

    it("computes a sample as the engine's CLI does", () => {
        const stats = readStats({
            cpu_stats: { cpu_usage: { total_usage: 300 }, system_cpu_usage: 2000, online_cpus: 4 },
            precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
            memory_stats: { usage: 5000, stats: { inactive_file: 1000 } }
        });
        expect(stats).toEqual({ cpuPercent: 80, memoryBytes: 4000 });
        expect(parseStatsLine("12.5%|1.5GiB / 4GiB")).toEqual({ cpuPercent: 12.5, memoryBytes: 1.5 * 1024 ** 3 });
        expect(parseStatsLine("nonsense")).toBeNull();
    });

    it("counts only the time it was awake", () => {
        const started = new Date("2027-01-01T00:00:00Z");
        const now = new Date("2027-01-01T02:00:00Z");
        expect(runningSeconds(started, null, 600, now)).toBe(6600);
        expect(runningSeconds(started, new Date("2027-01-01T01:00:00Z"), 0, now)).toBe(3600);
    });

    it("is idle after its minutes, and never with 0", () => {
        const now = new Date("2027-01-01T01:00:00Z");
        const heard = new Date("2027-01-01T00:20:00Z");
        expect(idleFor([heard, null], 30, now)).toBe(true);
        expect(idleFor([heard, new Date("2027-01-01T00:50:00Z")], 30, now)).toBe(false);
        expect(idleFor([heard], 0, now)).toBe(false);
        expect(idleFor([], 30, now)).toBe(false);
    });
});

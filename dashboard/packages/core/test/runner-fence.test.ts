import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runnerContainerLimits } from "../src/runners.js";
import { RUNNER_FENCE_IMAGE, RUNNER_FENCE_SCRIPT, RUNNER_FENCE_WAIT, runnerFenceScript } from "../src/runner-fence.js";

const daemon = readFileSync(new URL("../../../../crates/polaris-hostd/src/deploy.rs", import.meta.url), "utf8");

describe("the runner fence", () => {
    it("is the same fence on the host daemon's machine as over SSH", () => {
        expect(daemon).toContain(`const FENCE_SCRIPT: &str = "${RUNNER_FENCE_SCRIPT.replaceAll('"', '\\"')}";`);
        expect(daemon).toContain(`"${RUNNER_FENCE_IMAGE}"`);
    });

    it("black-holes every private range, 10/8 last, which is what the runner waits for", () => {
        for (const range of ["100.64.0.0/10", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16"]) {
            expect(RUNNER_FENCE_SCRIPT).toContain(range);
        }
        expect(RUNNER_FENCE_SCRIPT).toMatch(/10\.0\.0\.0\/8; do ip route add blackhole/);
        expect(RUNNER_FENCE_WAIT).toContain("0000000A");
    });
});

describe("runnerFenceScript", () => {
    it("lets private addresses through and nothing else", () => {
        const script = runnerFenceScript(["192.168.1.10", "169.254.169.254", "8.8.8.8", "1.1.1.1; reboot"]);
        expect(script).toContain('ip route add 192.168.1.10/32 via "$gw"; ');
        expect(script.match(/\/32/g)).toHaveLength(1);
        expect(script.endsWith(RUNNER_FENCE_SCRIPT)).toBe(true);
        expect(runnerFenceScript([])).toBe(RUNNER_FENCE_SCRIPT);
    });
});

describe("runnerContainerLimits", () => {
    const gb = 1024 ** 3;
    it("leaves the machine a core and part of its memory", () => {
        expect(runnerContainerLimits({ cpus: 8, memoryBytes: 32 * gb, diskFreeBytes: null }, 2)).toEqual({ cpus: 2, memoryMb: 8192 });
    });

    it("gives an unmeasured machine a small fixed share", () => {
        expect(runnerContainerLimits({ cpus: 0, memoryBytes: 0, diskFreeBytes: null }, 4)).toEqual({ cpus: 2, memoryMb: 4096 });
    });
});

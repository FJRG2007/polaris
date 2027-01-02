import { describe, expect, it } from "vitest";
import { resolveRunnerIsolation } from "../src/runners";
import {
    estimateVmCapacity,
    runnerVmLimits,
    vmPrepareScript,
    vmStartScript,
    vmSupport,
    vmSweepScript,
    VM_FIREWALL_SCRIPT,
    VM_REFUSALS
} from "../src/runner-vm";

const GB = 1024 ** 3;
const probe = (values: Record<string, string>) => (key: string) => ({ platform: "linux", kvm: "yes", vmroot: "yes", incus: "no", os: "ubuntu", oslike: "debian", osversion: "24.04", ...values })[key] ?? "";

describe("whether a server can run virtual machines", () => {
    it("says the one thing that stops it", () => {
        expect(vmSupport(probe({}))).toBe("ready");
        expect(vmSupport(probe({ kvm: "no" }))).toBe("noKvm");
        expect(vmSupport(probe({ vmroot: "no" }))).toBe("noRoot");
        expect(vmSupport(probe({ osversion: "22.04" }))).toBe("unsupportedOs");
        expect(vmSupport(probe({ osversion: "22.04", incus: "yes" }))).toBe("ready");
        expect(vmSupport(probe({ platform: "darwin" }))).toBe("unsupportedOs");
    });

    it("refuses a pool rather than downgrading it", () => {
        const ask = (over: object) => resolveRunnerIsolation("vm", { platform: "linux", containerEngine: true, reach: "login", vm: "ready", ...over });
        expect(ask({})).toMatchObject({ isolation: "vm", refusal: null });
        expect(ask({ vm: "noKvm" }).refusal).toBe(VM_REFUSALS.noKvm);
        expect(ask({ reach: "engine" }).refusal).toBe(VM_REFUSALS.local);
    });
});

describe("what a machine may take", () => {
    it("caps every machine and leaves the server some", () => {
        const limits = runnerVmLimits({ cpus: 16, memoryBytes: 64 * GB, diskFreeBytes: null }, 2);
        expect(limits).toEqual({ cpus: 4, memoryMb: 16384, diskGb: 80 });
        expect(estimateVmCapacity({ cpus: 4, memoryBytes: 8 * GB, diskFreeBytes: 100 * GB })).toBe(1);
        expect(estimateVmCapacity({ cpus: 2, memoryBytes: 4 * GB, diskFreeBytes: 100 * GB })).toBe(0);
    });
});

describe("the fence", () => {
    it("drops private ranges, the server itself and machine-to-machine traffic", () => {
        for (const net of ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10"]) {
            expect(VM_FIREWALL_SCRIPT).toContain(net);
        }
        expect(VM_FIREWALL_SCRIPT).toContain('iifname "polarisci0" drop');
        const setup = vmPrepareScript({ alias: "polaris-runner-x", url: "https://example.invalid/r.tgz", sha256: "0".repeat(64) });
        expect(setup).toContain("security.port_isolation=true");
    });

    it("starts no machine without it, and every start is capped and throwaway", () => {
        const script = vmStartScript({ name: "polaris-vm-abc", alias: "polaris-runner-x", priority: "low", limits: { cpus: 2, memoryMb: 4096, diskGb: 80 } });
        expect(script.indexOf("nft list table inet polaris_ci")).toBeLessThan(script.indexOf("incus launch"));
        for (const part of ["--vm", "--ephemeral", "limits.cpu=2", "limits.memory=4096MiB", "size=80GiB"]) expect(script).toContain(part);
    });

    it("sweeps only labelled machines and never trusts a name", () => {
        const script = vmSweepScript(["polaris-a-1", "x; rm -rf /"]);
        expect(script).toContain("user.polaris.runner=1");
        expect(script).not.toContain("rm -rf");
    });
});

/**
 * A server run reads a stranger's pull request with a shell, so what matters is
 * what its container is started with: fenced, capped, and reaching nothing
 * private but Polaris itself.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { composeUp, lookup } = vi.hoisted(() => ({ composeUp: vi.fn(), lookup: vi.fn() }));

vi.mock("node:dns/promises", () => ({ lookup, default: { lookup } }));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "http://polaris.local:3000" }));
vi.mock("@/lib/deploy/ports-hostd", () => ({
    HostdPorts: class {
        composeUp = composeUp;
    }
}));
vi.mock("@/lib/github-installation-scope", () => ({ runPermissions: () => ({}) }));
vi.mock("@/lib/agents/agent-run-service", () => ({ markRunStarted: async () => undefined }));
vi.mock("@/lib/agents/leftover-containers", () => ({ reapLeftoverContainers: async () => undefined }));
vi.mock("@/lib/github-service", () => ({ cloneAuthHeader: () => "header" }));
vi.mock("@/lib/agents/repository-token", () => ({ repositoryToken: async () => "token" }));
vi.mock("@/lib/agents/run-token", () => ({
    runRepository: async () => ({ push: "disabled" }),
    linkedRepositories: async () => [],
    linkedReadToken: async () => null
}));

const { startServerRun } = await import("@/lib/agents/agent-server-executor");

describe("a server run's container", () => {
    beforeEach(() => {
        composeUp.mockReset();
        lookup.mockReset();
    });

    async function started() {
        await startServerRun({ runId: "r1", runToken: "t", repoId: "p", repoFullName: "acme/site", prompt: "review" });
        return composeUp.mock.calls[0]![0].services[0];
    }

    it("is fenced, capped and waits for the fence before it clones", async () => {
        lookup.mockResolvedValue([{ address: "203.0.113.7" }]);
        const service = await started();
        expect(service.fenced).toBe(true);
        expect(service.fenceAllow).toEqual([]);
        expect(service.cpus).toBeGreaterThan(0);
        expect(service.memoryMb).toBeGreaterThan(0);
        expect(service.volumes).toEqual([]);
        expect(service.command[2].indexOf("/proc/net/route")).toBeLessThan(service.command[2].indexOf("git clone"));
    });

    it("reaches Polaris on the LAN by its address and nothing else there", async () => {
        lookup.mockResolvedValue([{ address: "192.168.1.10" }]);
        const service = await started();
        expect(service.fenceAllow).toEqual(["192.168.1.10"]);
        expect(service.extraHosts).toEqual(["polaris.local:192.168.1.10"]);
    });
});

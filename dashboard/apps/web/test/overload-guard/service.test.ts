/**
 * One pass over the servers: the guard is put where it is missing, told what may
 * be restarted, and what it did is told once.
 */

import { readFileSync } from "node:fs";
import { shortHash } from "@polaris/deploy";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GuardPolicy, GuardStatus } from "@/lib/overload-guard/report";

const HOST = "0195b1de-0000-7000-8000-000000000001";
const settings = new Map<string, string>();
let local: { status: unknown } | null;
let remote: { state: string; status?: GuardStatus };
const localPolicies: GuardPolicy[] = [];
const remotePolicies: GuardPolicy[] = [];
const told: Record<string, unknown>[] = [];
const ensureServerGuard = vi.fn(async () => true);

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void settings.set(key, value)
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        application: {
            findMany: async ({ where }: { where: { target: { kind: string } } }) =>
                where.target.kind === "local"
                    ? [
                          { id: "web", name: "Shop", overloadPriority: "never" },
                          { id: "jobs", name: "Jobs", overloadPriority: "first" },
                          { id: "api", name: "Api", overloadPriority: "normal" }
                      ]
                    : []
        },
        managedDatabase: {
            findMany: async () => [{ name: "Orders", containerName: "orders-db" }]
        }
    }
}));
vi.mock("@polaris/hostd-client", () => ({
    HostdClient: class {
        async hostGuard() {
            return local;
        }
        async setHostGuard(policy: GuardPolicy) {
            localPolicies.push(policy);
            return true;
        }
    }
}));
vi.mock("@/lib/build-stamp", () => ({ buildStamp: () => "build-1" }));
vi.mock("@/lib/local-server", () => ({ getLocalServerName: async () => "Home" }));
vi.mock("@/lib/deploy/image-store-lock", () => ({ LOCAL_MACHINE: "local" }));
vi.mock("@/lib/deploy/server-space", () => ({
    serversWithDeployments: async () => [{ id: HOST, name: "Rack" }]
}));
vi.mock("@/lib/notifications/operators", () => ({
    notifyOperators: async (notice: Record<string, unknown>) => void told.push(notice)
}));
vi.mock("@/lib/overload-guard/server-guard", () => ({
    ensureServerGuard,
    readServerGuard: async () => remote,
    setServerGuardPolicy: async (_: string, policy: GuardPolicy) => {
        remotePolicies.push(policy);
        return true;
    }
}));

const service = await import("@/lib/overload-guard/service");

const example = JSON.parse(
    readFileSync(
        new URL(
            "../../../../../crates/polaris-hostd/src/guard-status.example.json",
            import.meta.url
        ),
        "utf8"
    )
) as GuardStatus;
const NOW = example.at * 1000;

beforeEach(() => {
    settings.clear();
    local = { status: example };
    remote = { state: "running", status: { ...example, state: { ...example.state, events: [] } } };
    for (const list of [localPolicies, remotePolicies, told]) list.length = 0;
    ensureServerGuard.mockClear();
});

describe("the policy", () => {
    it("never restarts a database nor a service marked so", async () => {
        expect(await service.policyFor("local")).toEqual({
            enabled: true,
            restart: true,
            protect: [`polaris-${shortHash("web", 8)}`, "orders-db"],
            expendable: [`polaris-${shortHash("jobs", 8)}`]
        });
    });

    it("keeps what was chosen for that server, and only that one", async () => {
        await service.setGuardChoice("local", { enabled: false, restart: false });
        expect(localPolicies.at(-1)).toMatchObject({ enabled: false, restart: false });
        expect(await service.readGuardChoice(HOST)).toEqual({ enabled: true, restart: true });
    });
});

describe("a pass", () => {
    it("tells what happened once, and hands over the policy", async () => {
        expect(await service.watchOverload(NOW)).toBe(2);
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({ level: "danger", href: "/apps/servers/local" });
        expect(localPolicies).toHaveLength(1);
        expect(remotePolicies).toHaveLength(1);
        await service.watchOverload(NOW + 60_000);
        expect(told).toHaveLength(1);
    });

    it("says a service had stopped answering, not that the server nearly went down", async () => {
        const revived = {
            ...example.state.events[0]!,
            kind: "restarted" as const,
            detail: "not-answering"
        };
        local = { status: { ...example, state: { ...example.state, events: [revived] } } };
        await service.watchOverload(NOW);
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({ level: "warning" });
    });

    it("puts the guard on a server that has none, without insisting every minute", async () => {
        remote = { state: "missing" };
        await service.watchOverload(NOW);
        await service.watchOverload(NOW + 60_000);
        expect(ensureServerGuard).toHaveBeenCalledTimes(1);
        await service.watchOverload(NOW + 11 * 60_000);
        expect(ensureServerGuard).toHaveBeenCalledTimes(2);
    });

    it("updates it once per build, and leaves a server that does not answer alone", async () => {
        await service.watchOverload(NOW);
        await service.watchOverload(NOW + 60_000);
        expect(ensureServerGuard).toHaveBeenCalledTimes(1);
        settings.clear();
        remote = { state: "unreachable" };
        await service.watchOverload(NOW);
        expect(ensureServerGuard).toHaveBeenCalledTimes(1);
    });

    it("says nothing and breaks nothing on a daemon that predates it", async () => {
        local = null;
        expect(await service.watchOverload(NOW)).toBe(1);
        expect(told).toHaveLength(0);
        expect(await service.readGuard("local", NOW)).toEqual({ state: "unavailable" });
    });
});

it("names a service by its containers", async () => {
    const nameOf = await service.serviceNames("local");
    expect(nameOf({ container: "x", project: `polaris-${shortHash("web", 8)}-r2` })).toBe("Shop");
    expect(nameOf({ container: "orders-db", project: null })).toBe("Orders");
    expect(nameOf({ container: "other", project: null })).toBe("other");
});

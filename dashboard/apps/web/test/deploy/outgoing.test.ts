/**
 * Limiting where an environment's services connect to: which addresses the list
 * takes, what the proxy is told, what refuses an environment, and that no service
 * is ever on a network with a route out.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
    isPrivateNetwork,
    isRoutelessNetwork,
    ownNamesNetwork,
    serviceNetworks,
    ensurePrivateNetworksScript
} from "@polaris/deploy";

const state = vi.hoisted(() => ({
    capable: true,
    mode: "limited",
    hosts: '["api.example.com"]',
    apps: [] as Record<string, unknown>[],
    databases: [] as Record<string, unknown>[],
    links: [] as Record<string, unknown>[],
    paths: [] as Record<string, unknown>[],
    old: 0,
    settings: new Map<string, string>(),
    up: [] as { project: string; services: { env: Record<string, string>; networks: string[] }[] }[],
    down: [] as string[]
}));

vi.mock("@polaris/config", () => ({
    getCapabilities: () => ({
        privateNetworks: true,
        privateNames: true,
        limitedNetworks: state.capable
    })
}));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.example.com" }));
vi.mock("@/lib/setting-store", () => ({
    setSetting: async (key: string, value: string | null) => {
        if (value === null) state.settings.delete(key);
        else state.settings.set(key, value);
    }
}));
vi.mock("@/lib/deploy/runtime", () => ({
    getPorts: async () => ({
        composeUp: async (spec: (typeof state.up)[number]) => void state.up.push(spec),
        composeDown: async (project: string) => void state.down.push(project)
    })
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        application: {
            findMany: async () => state.apps,
            count: async () => state.apps.length,
            findUnique: async () => ({ environment: { id: "env", networkMode: state.mode } })
        },
        managedDatabase: {
            findMany: async () => state.databases,
            count: async () => state.databases.length
        },
        privateLink: { findMany: async () => state.links },
        privatePath: { findMany: async () => state.paths },
        deployment: { count: async () => state.old, findMany: async () => [] },
        environment: {
            findUnique: async () => ({ outgoingHosts: state.hosts, networkMode: state.mode })
        },
        deployTarget: {
            findMany: async () => [TARGET],
            findUnique: async () => ({ ...TARGET, name: "Box" })
        },
        setting: {
            findMany: async ({ where }: { where: { key: { startsWith: string } } }) =>
                [...state.settings]
                    .filter(([key]) => key.startsWith(where.key.startsWith))
                    .map(([key, value]) => ({ key, value }))
        }
    }
}));

const TARGET = {
    id: "target",
    kind: "local",
    hostId: null,
    runtime: "compose",
    proxyNetwork: "polaris-proxy"
};
const app = (extra: Record<string, unknown> = {}) => ({
    id: "web",
    name: "web",
    sourceType: "image",
    sourceConfig: "{}",
    publishPort: false,
    externalNetworks: "[]",
    currentDeploymentId: "live",
    target: TARGET,
    ...extra
});

const outgoing = await import("@/lib/deploy/outgoing");
const schema = await import("@/lib/deploy/outgoing-schema");

afterEach(() => {
    Object.assign(state, {
        capable: true,
        mode: "limited",
        hosts: '["api.example.com"]',
        apps: [],
        databases: [],
        links: [],
        paths: [],
        old: 0,
        up: [],
        down: []
    });
    state.settings.clear();
});

describe("the addresses", () => {
    it.each([
        ["API.Example.com.", "api.example.com"],
        ["https://api.example.com/v1?x=1", "api.example.com"],
        ["*.example.com", "*.example.com"],
        ["smtp.example.com:587", "smtp.example.com:587"],
        ["192.0.2.10:5432", "192.0.2.10:5432"]
    ])("keeps %s as %s", (typed, kept) => expect(schema.outgoingEntry(typed)).toBe(kept));

    it.each(["", "*", "*.com", "localhost", "example.com:0", "example.com:70000", "*.a.com:443", "a b.com", "999.1.1.1", "[::1]:80"])(
        "refuses %s",
        (typed) => expect(schema.outgoingEntry(typed)).toBeNull()
    );

    it("allows nothing when the stored list cannot be read", () => {
        expect(schema.storedOutgoing("not json")).toEqual([]);
        expect(schema.storedOutgoing('["ok.example.com","*"]')).toEqual([]);
    });

    it("opens the web for a host, one port for an address with one, and this Polaris", () => {
        expect(
            schema.outgoingPolicy(
                ["*.example.org", "api.example.com", "smtp.example.com:587"],
                "https://polaris.example.com"
            )
        ).toEqual({
            exact: ["api.example.com"],
            suffixes: ["example.org"],
            trusted: ["polaris.example.com:443", "smtp.example.com:587"],
            beside: true
        });
    });
});

describe("the networks", () => {
    const input = {
        mode: "limited" as const,
        proxyNetwork: "polaris-proxy",
        environmentId: "env",
        serviceId: "web",
        names: true,
        crossLinks: ["polaris-net-x0123456789"]
    };

    it("puts a service on none with a route out", () => {
        const networks = serviceNetworks(input);
        expect(networks).toHaveLength(2);
        expect(networks.every((name) => isPrivateNetwork(name) && isRoutelessNetwork(name))).toBe(true);
        expect(ownNamesNetwork(input)).toBe(networks[1]);
    });

    it("gives the proxy exactly one the services are not on", () => {
        const [proxy] = outgoing.outgoingSpec("env", [], null).services;
        const services = serviceNetworks(input);
        expect(proxy!.networks!.filter((name) => !services.includes(name))).toHaveLength(1);
        expect(proxy!.ports).toEqual([]);
    });

    it("makes them closed on another server, and stops when one is not", () => {
        const script = ensurePrivateNetworksScript(serviceNetworks(input), false).join("\n");
        for (const line of script.split("\n").filter((one) => one.includes("network create")))
            expect(line.match(/network create/g)!.length).toBe(line.match(/--internal/g)!.length);
        expect(script).toContain("has a route out of this server");
    });
});

describe("a deploy in a limited environment", () => {
    const environment = { id: "env", networkMode: "limited" };

    it("changes nothing anywhere else", async () => {
        await expect(
            outgoing.holdToOutgoing({ id: "web", name: "web" }, { id: "env", networkMode: "environment" }, TARGET)
        ).resolves.toBeNull();
    });

    it("points the service at the proxy, and its neighbors directly", async () => {
        state.apps = [app()];
        const variables = await outgoing.holdToOutgoing({ id: "web", name: "web" }, environment, TARGET);
        expect(variables!.HTTPS_PROXY).toBe(`http://${outgoing.outgoingName("env")}:3128`);
        expect(variables!.NO_PROXY).toContain(".polaris.internal");
    });

    it("is refused on a server that cannot hold it, never left open", async () => {
        state.capable = false;
        await expect(
            outgoing.holdToOutgoing({ id: "web", name: "web" }, environment, TARGET)
        ).rejects.toThrow(/updated from Settings/);
    });

    it.each([
        [{ publishPort: true }, "port"],
        [{ sourceConfig: '{"tcpProxies":[{"port":1}]}' }, "port"],
        [{ sourceType: "compose" }, "compose"],
        [{ externalNetworks: '[{"name":"mine","aliases":[]}]' }, "networks"],
        [{ target: { ...TARGET, runtime: "swarm" } }, "cluster"]
    ])("is refused with another way out: %j", async (extra, obstacle) => {
        state.apps = [app(extra)];
        expect(await outgoing.outgoingBlockers("env")).toEqual([{ id: "web", name: "web", obstacle }]);
        await expect(outgoing.assertCanLimit("env")).rejects.toThrow(/web cannot run/);
    });

    it("counts links to other projects and paths to other servers", async () => {
        state.apps = [app()];
        state.databases = [{ id: "db", name: "db", exposePort: null, target: TARGET }];
        state.links = [{ targetId: "db", sourceId: "elsewhere" }];
        state.paths = [{ serviceId: "web" }];
        expect((await outgoing.outgoingBlockers("env")).map((one) => one.obstacle)).toEqual([
            "paths",
            "links"
        ]);
    });
});

describe("the proxy", () => {
    it("starts once for services deployed together, with the stored list", async () => {
        await Promise.all([
            outgoing.startOutgoing("application", "a", TARGET, "owner"),
            outgoing.startOutgoing("application", "b", TARGET, "owner")
        ]);
        expect(state.up).toHaveLength(1);
        const policy = state.up[0]!.services[0]!.env.POLARIS_EGRESS_POLICY!;
        expect(JSON.parse(Buffer.from(policy, "base64").toString()).exact).toEqual(["api.example.com"]);
    });

    it("takes a changed list at once", async () => {
        await outgoing.startOutgoing("application", "a", TARGET, "owner");
        state.hosts = '["new.example.com"]';
        await expect(outgoing.applyOutgoingHosts("env")).resolves.toEqual([]);
        expect(state.up).toHaveLength(2);
    });

    it("stays while something still goes out by it, and goes after", async () => {
        await outgoing.startOutgoing("application", "a", TARGET, "owner");
        state.apps = [app()];
        await expect(outgoing.settleOutgoing()).resolves.toBe(0);
        state.mode = "environment";
        await outgoing.leaveOutgoing("env");
        state.old = 1;
        await expect(outgoing.settleOutgoing()).resolves.toBe(0);
        state.old = 0;
        await expect(outgoing.settleOutgoing()).resolves.toBe(1);
        expect(state.down).toEqual([outgoing.outgoingName("env")]);
        expect(state.settings.size).toBe(0);
    });
});

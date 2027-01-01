import { describe, expect, it } from "vitest";
import { onboardingScript } from "../src/onboarding.js";
import type { AppDeployPlan, DbDeployPlan } from "../src/runtime/driver.js";
import { appComposeSpec, dbComposeSpec, renderComposeYaml } from "../src/compose-spec.js";
import {
    ensurePrivateNetworksScript,
    environmentNetwork,
    privateSubnet,
    isPrivateNetwork,
    joinsProxy,
    linksOfLayout,
    privateNetworksOf,
    serviceNetwork,
    serviceNetworks
} from "../src/networks.js";

const PROXY = "polaris-proxy";

function appPlan(overrides: Partial<AppDeployPlan> = {}): AppDeployPlan {
    return {
        ref: { name: "shop-web-abc123", project: "polaris-abcd1234" },
        build: { method: "image", name: "web", contextPath: ".", imageRef: "nginx:1.27" },
        env: {},
        replicas: 1,
        domains: [{ hostname: "shop.example.test", targetPort: 80, certResolver: "le" }],
        volumes: [],
        ...overrides
    };
}

function dbPlan(overrides: Partial<DbDeployPlan> = {}): DbDeployPlan {
    return {
        ref: { name: "shop-db-abc123", project: "polaris-db-abcd1234" },
        image: "postgres:16",
        env: {},
        volumeName: "postgres-data-abcd1234",
        dataPath: "/var/lib/postgresql/data",
        ...overrides
    };
}

describe("private network names", () => {
    it("derives one stable name per environment and per service, in the shape the daemon accepts", () => {
        const environment = environmentNetwork("0192a0b1-0000-7000-8000-000000000001");
        expect(environment).toBe(environmentNetwork("0192a0b1-0000-7000-8000-000000000001"));
        expect(environment).toMatch(/^polaris-net-e[a-f0-9]{10}$/);
        expect(serviceNetwork("0192a0b1-0000-7000-8000-000000000001")).toMatch(
            /^polaris-net-s[a-f0-9]{10}$/
        );
        expect(serviceNetwork("x")).not.toBe(environmentNetwork("x"));
        expect(isPrivateNetwork(environment)).toBe(true);
        for (const other of [
            PROXY,
            "polaris-hub",
            "polaris-net-",
            "polaris-net-z0123456789",
            "polaris-net-eABCDEF0123"
        ]) {
            expect(isPrivateNetwork(other)).toBe(false);
        }
    });

    it("asks for the same ranges as the daemon", () => {
        // FNV-1a("a") is 0xe40c292c: slot 0x92c of the /12.
        expect(privateSubnet("a", 0)).toBe("10.217.44.0/24");
        expect(privateSubnet("a", 1)).toBe("10.217.45.0/24");
    });

    it("never gives a network a Starlink dish's or a home LAN's addresses (BUG-0502)", () => {
        // Every slot of the pool, so no name and no attempt can fall outside it.
        const slots = new Set<string>();
        for (let attempt = 0; attempt < 4096; attempt++) {
            const subnet = privateSubnet("polaris-net-e0123456789", attempt);
            const [a, b] = subnet.split(".").map(Number);
            expect(a).toBe(10);
            expect(b).toBeGreaterThanOrEqual(208);
            expect(b).toBeLessThanOrEqual(223);
            expect(subnet.endsWith(".0/24")).toBe(true);
            slots.add(subnet);
        }
        expect(slots.size).toBe(4096);
    });

    it("creates a network on another server only with a subnet that server does not route", () => {
        const script = ensurePrivateNetworksScript(["polaris-net-e0123456789"], false).join("\n");
        const creates = script.match(/network create [^|;{}]*/g) ?? [];
        expect(creates.length).toBeGreaterThan(0);
        for (const create of creates) expect(create).toContain('--subnet "$s"');
        expect(script).toContain('ip -4 route show root "$s"');
    });
});

describe("which networks a service joins", () => {
    const base = { proxyNetwork: PROXY, environmentId: "env-1", serviceId: "svc-a" };

    it("leaves every service of a shared environment on the proxy network, as before", () => {
        expect(serviceNetworks({ ...base, mode: "shared", joinsProxy: false })).toEqual([PROXY]);
    });

    it("puts an environment's services on its own network and never on the proxy, routed or not", () => {
        const own = environmentNetwork("env-1");
        expect(serviceNetworks({ ...base, mode: "environment", joinsProxy: true })).toEqual([own]);
        expect(serviceNetworks({ ...base, mode: "environment", joinsProxy: false })).toEqual([own]);
    });

    it("leaves no network in common between a routed service and another project's", () => {
        const modes = ["environment", "links"] as const;
        for (const mine of modes)
            for (const theirs of modes) {
                const a = serviceNetworks({
                    proxyNetwork: PROXY,
                    environmentId: "env-a",
                    serviceId: "svc-a",
                    mode: mine,
                    joinsProxy: true,
                    names: true
                });
                const b = serviceNetworks({
                    proxyNetwork: PROXY,
                    environmentId: "env-b",
                    serviceId: "svc-b",
                    mode: theirs,
                    joinsProxy: true,
                    names: true
                });
                expect(a.filter((name) => b.includes(name))).toEqual([]);
                expect(a).not.toContain(PROXY);
            }
        // A shared environment stays on the proxy, so it shares nothing with an
        // isolated one - and only other shared ones reach it, which is what
        // isolating every environment ends.
        const shared = serviceNetworks({ ...base, mode: "shared" });
        const isolated = serviceNetworks({ ...base, environmentId: "env-b", mode: "environment" });
        expect(shared.filter((name) => isolated.includes(name))).toEqual([]);
    });

    it("joins in links mode only the networks of the services it links to", () => {
        const links = [
            { source: "svc-a", target: "db-1" },
            { source: "svc-a", target: "svc-b" },
            { source: "svc-c", target: "svc-a" },
            { source: "svc-a", target: "svc-a" }
        ];
        const joined = serviceNetworks({ ...base, mode: "links", joinsProxy: false, links });
        expect(joined[0]).toBe(serviceNetwork("svc-a"));
        expect(new Set(joined)).toEqual(
            new Set([serviceNetwork("svc-a"), serviceNetwork("db-1"), serviceNetwork("svc-b")])
        );
        // svc-c links to svc-a, so it is svc-c that joins svc-a's network, not the reverse.
        expect(joined).not.toContain(serviceNetwork("svc-c"));
        const database = serviceNetworks({
            ...base,
            serviceId: "db-1",
            mode: "links",
            joinsProxy: false,
            links
        });
        expect(database).toEqual([serviceNetwork("db-1")]);
    });

    it("reads links out of a stored canvas layout, and nothing out of a malformed one", () => {
        expect(
            linksOfLayout('{"pos":{},"links":[{"source":"a","target":"b"},{"source":1},null]}')
        ).toEqual([{ source: "a", target: "b" }]);
        expect(linksOfLayout("{")).toEqual([]);
        expect(linksOfLayout(null)).toEqual([]);
        expect(linksOfLayout('{"links":"no"}')).toEqual([]);
    });

    it("keeps nothing in a private mode on the proxy network: the edge is on its private one", () => {
        expect(joinsProxy({ local: true, published: true, routed: true })).toBe(false);
        expect(joinsProxy({ local: true, published: false, routed: true })).toBe(false);
        expect(joinsProxy({ local: false, published: true, routed: true })).toBe(false);
        expect(joinsProxy({ local: false, published: false, routed: false })).toBe(false);
    });

    it("lists only the private networks out of a mixed list", () => {
        const own = environmentNetwork("env-1");
        expect(privateNetworksOf([PROXY, own, "polaris-hub", own])).toEqual([own]);
    });
});

describe("the compose a private service is deployed with", () => {
    it("keeps a plan with no networks exactly where it always was", () => {
        const spec = appComposeSpec(appPlan(), "nginx:1.27", PROXY);
        expect(spec.services[0]?.networks).toEqual([PROXY]);
        expect(spec.networks).toEqual([PROXY]);
        expect(spec.services[0]?.labels["traefik.docker.network"]).toBe(PROXY);
        expect(dbComposeSpec(dbPlan(), PROXY).networks).toEqual([PROXY]);
    });

    it("joins the planned networks, and points the edge at the one it can reach the service on", () => {
        const own = environmentNetwork("env-1");
        const routed = appComposeSpec(appPlan({ networks: [PROXY, own] }), "nginx:1.27", PROXY);
        expect(routed.services[0]?.networks).toEqual([PROXY, own]);
        expect(routed.services[0]?.labels["traefik.docker.network"]).toBe(PROXY);

        const unrouted = appComposeSpec(appPlan({ networks: [own] }), "nginx:1.27", PROXY);
        expect(unrouted.services[0]?.networks).toEqual([own]);
        expect(unrouted.networks).toEqual([own]);
        expect(unrouted.services[0]?.labels["traefik.docker.network"]).toBe(own);
    });

    it("keeps a database off the proxy network when it has a private one", () => {
        const own = environmentNetwork("env-1");
        const spec = dbComposeSpec(dbPlan({ networks: [own] }), PROXY);
        expect(spec.services[0]?.networks).toEqual([own]);
        const yaml = renderComposeYaml(spec, "/v", "/m");
        expect(yaml).toContain(`  ${own}:\n    external: true`);
        expect(yaml).not.toContain(PROXY);
    });

    it("still adds the extra networks a plan asks for after the planned ones", () => {
        const own = environmentNetwork("env-1");
        const spec = appComposeSpec(
            appPlan({ networks: [own], extraNetworks: ["polaris-hub", own] }),
            "img",
            PROXY
        );
        expect(spec.services[0]?.networks).toEqual([own, "polaris-hub"]);
    });
});

describe("making private networks on another server", () => {
    it("creates each private network once, with a fallback, and attaches that server's edge", () => {
        const own = environmentNetwork("env-1");
        const script = ensurePrivateNetworksScript([PROXY, own, own, "polaris-hub"], false);
        expect(script).toHaveLength(2);
        expect(script[0]).toContain(`if ! docker network inspect ${own} >/dev/null 2>&1; then`);
        expect(script[0]).toContain(`--driver bridge --subnet "$s" ${own}`);
        expect(script[0]).toContain(privateSubnet(own, 0));
        expect(script[0]).toContain("exit 1");
        expect(script[1]).toBe(
            `for c in polaris-traefik polaris-edge-guard; do docker network connect ${own} "$c" >/dev/null 2>&1 || true; done`
        );
        // The shared networks are never created or touched here.
        expect(script.join("\n")).not.toContain("polaris-hub");
        expect(script.join("\n")).not.toContain(`network create ${PROXY}`);
    });

    it("makes an attachable overlay for a swarm", () => {
        const script = ensurePrivateNetworksScript([environmentNetwork("env-1")], true);
        expect(script[0]).toContain("--driver overlay --attachable");
    });

    it("has nothing to do for a service on the shared networks alone", () => {
        expect(ensurePrivateNetworksScript([PROXY, "polaris-hub"], false)).toEqual([]);
    });

    it("rejoins the private networks when the edge is recreated", () => {
        const script = onboardingScript({ proxyNetwork: PROXY, acmeEmail: "ops@example.test" });
        expect(script).toContain("docker network ls -q --filter label=polaris.network=private");
        expect(script.indexOf("label=polaris.network=private")).toBeGreaterThan(
            script.indexOf("docker run -d --name polaris-traefik")
        );
    });
});

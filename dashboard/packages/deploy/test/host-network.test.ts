/**
 * The Matter bridge on the host's network, and nothing else of Polaris's.
 *
 * The host daemon accepts `network_mode: host` for one image in one shape, so the
 * spec the planner emits has to be exactly that shape - and a service that is not
 * the bridge must never come out of the planner with it.
 */

import { describe, expect, it } from "vitest";
import { appComposeSpec } from "../src/compose-spec.js";
import { hostNetworkPlan } from "../src/host-network.js";
import type { AppDeployPlan } from "../src/runtime/driver.js";

const IMAGE = "ghcr.io/fjrg2007/polaris-matter-bridge:latest";

function bridgePlan(): AppDeployPlan {
    return {
        ref: { name: "matter-bridge-ab12", project: "polaris-ab12" },
        build: { method: "image", name: "matter-bridge", contextPath: ".", imageRef: IMAGE },
        env: { BRIDGE_USERNAME: "polaris", BRIDGE_PASSWORD: "x".repeat(32) },
        replicas: 1,
        expose: { host: 24680, container: 5590 },
        private: false,
        networks: ["polaris-proxy", "polaris-net-n0123456789"],
        extraNetworks: ["operators-own"],
        networkAliases: { "polaris-net-n0123456789": ["bridge"] },
        alias: "matter-bridge",
        forwardPort: 5590,
        awaitPort: true,
        extraPorts: [{ host: 1, container: 2 }],
        command: ["sh"],
        limits: { cpus: 1, memoryMb: 512, gpus: "all" },
        domains: [{ hostname: "bridge.example.test", targetPort: 5590, certResolver: "le" }],
        volumes: [{ mountPath: "/data", source: "data", kind: "volume" }]
    } as unknown as AppDeployPlan;
}

describe("a service on the host's network", () => {
    const spec = appComposeSpec(hostNetworkPlan(bridgePlan()), IMAGE, "polaris-proxy");
    const [service] = spec.services;

    it("is the one service, on the host, with the registry's image asked for again", () => {
        expect(spec.services).toHaveLength(1);
        expect(service?.networkMode).toBe("host");
        expect(service?.image).toBe(IMAGE);
        expect(service?.pullPolicy).toBe("always");
    });

    it("publishes nothing and joins nothing of Polaris's", () => {
        expect(service?.ports).toEqual([]);
        expect(service?.networks).toEqual([]);
        expect(spec.networks).toEqual([]);
        expect(service?.aliases).toBeUndefined();
        expect(service?.networkAliases).toBeUndefined();
        expect(service?.extraHosts).toBeUndefined();
        expect(service?.labels).toEqual({});
    });

    it("keeps the fabric volume under its own name and no override of the image", () => {
        expect(service?.volumes).toEqual([{ source: "data", target: "/data", kind: "volume" }]);
        expect(spec.volumes).toEqual(["data"]);
        expect(service?.command).toBeUndefined();
        expect(service?.entrypoint).toBeUndefined();
    });

    it("keeps the ceilings but never a card", () => {
        expect(service?.cpus).toBe(1);
        expect(service?.memoryMb).toBe(512);
        expect(service?.gpus).toBeUndefined();
    });

    it("tells the bridge to stay off the LAN", () => {
        expect(service?.env.BRIDGE_HOST_NETWORK).toBe("1");
    });

    it("carries no route and no forwarder", () => {
        const plan = hostNetworkPlan(bridgePlan());
        expect(plan.domains).toEqual([]);
        expect(plan.forwardPort).toBeUndefined();
        expect(plan.awaitPort).toBeUndefined();
        expect(plan.alias).toBeUndefined();
    });
});

describe("an ordinary service", () => {
    it("never gets the host's network from the planner", () => {
        const [service] = appComposeSpec({ ...bridgePlan(), domains: [] }, IMAGE, "polaris-proxy").services;
        expect(service?.networkMode).toBeUndefined();
    });
});

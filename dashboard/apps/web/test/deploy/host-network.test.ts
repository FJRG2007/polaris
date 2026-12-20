/**
 * Which services run on the host's own network, decided from the catalog and
 * what the daemon says it can do - never stored, so an install made before the
 * setting existed is moved by its next deploy.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ hostNetwork: true, catalogId: "matter-bridge" as string | null }));

vi.mock("@polaris/config", () => ({
    getCapabilities: () => ({ hostNetwork: state.hostNetwork })
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        installedApp: {
            findFirst: async () => (state.catalogId ? { catalogId: state.catalogId } : null)
        }
    }
}));

import { hostNetworkImageFor, ranOnHostNetwork } from "@/lib/deploy/host-network";

const local = { id: "a", target: { kind: "local", runtime: "compose" }, volumes: [{ kind: "volume" }] };

beforeEach(() => {
    state.hostNetwork = true;
    state.catalogId = "matter-bridge";
});

describe("hostNetworkImageFor", () => {
    it("is the bridge's registry image on this machine with a capable daemon", async () => {
        expect(await hostNetworkImageFor(local)).toBe("ghcr.io/fjrg2007/polaris-matter-bridge:latest");
    });

    it("stays isolated under a daemon that predates host networking", async () => {
        state.hostNetwork = false;
        expect(await hostNetworkImageFor(local)).toBeNull();
    });

    it("stays isolated on another server, on swarm, or with a share for a volume", async () => {
        expect(await hostNetworkImageFor({ ...local, target: { kind: "host", runtime: "compose" } })).toBeNull();
        expect(await hostNetworkImageFor({ ...local, target: { kind: "local", runtime: "swarm" } })).toBeNull();
        expect(await hostNetworkImageFor({ ...local, volumes: [{ kind: "nas" }] })).toBeNull();
    });

    it("is never granted to another app or to a service that is no install", async () => {
        state.catalogId = "mqtt-broker";
        expect(await hostNetworkImageFor(local)).toBeNull();
        state.catalogId = null;
        expect(await hostNetworkImageFor(local)).toBeNull();
    });
});

describe("ranOnHostNetwork", () => {
    it("is true for the registry's image and false for a kept release or nothing", () => {
        expect(ranOnHostNetwork("ghcr.io/fjrg2007/polaris-matter-bridge:latest")).toBe(true);
        expect(ranOnHostNetwork("polaris-release/marketplace-matter-bridge-ab12:0123456789ab")).toBe(false);
        expect(ranOnHostNetwork(null)).toBe(false);
        expect(ranOnHostNetwork("")).toBe(false);
    });
});

/**
 * After an update the desktop gateway is a new container, off every tailnet
 * connector's sealed network. Boot starts each running connector again, which
 * is what joins the gateway to its network; one that is off is left alone.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    support: "ready" as string,
    states: new Map<string, string>(),
    started: [] as string[],
    paths: [] as { id: string; name: string; kind: string; config: unknown; encryptedSecret: null; secretNonce: null; secretKeyId: null }[]
}));

vi.mock("@polaris/db", () => ({
    prisma: { remoteNetworkPath: { findMany: vi.fn(async () => state.paths) } }
}));

vi.mock("@/lib/remote-desktops-tailnet", () => ({
    tailnetSupport: () => state.support,
    connectorStatus: async (id: string) => ({ state: state.states.get(id) ?? "off" }),
    connectorHostname: (name: string) => `polaris-${name}`,
    startConnector: async (id: string) => void state.started.push(id)
}));

const path = (id: string) => ({ id, name: id, kind: "tailscale", config: {}, encryptedSecret: null, secretNonce: null, secretKeyId: null });

describe("bringing connectors back within the gateway's reach", () => {
    beforeEach(() => {
        state.support = "ready";
        state.states.clear();
        state.started = [];
        state.paths = [path("a"), path("b"), path("c")];
    });

    it("starts every connector that is up again, and leaves one that is off or stopped", async () => {
        state.states.set("a", "connected").set("b", "off").set("c", "stopped");
        const { rejoinTailnetConnectors } = await import("@/lib/remote-desktops-host");
        await rejoinTailnetConnectors();
        expect(state.started).toEqual(["a"]);
    });

    it("does nothing where this Polaris cannot run a connector", async () => {
        state.support = "limited";
        state.states.set("a", "connected");
        const { rejoinTailnetConnectors } = await import("@/lib/remote-desktops-host");
        await rejoinTailnetConnectors();
        expect(state.started).toEqual([]);
    });
});

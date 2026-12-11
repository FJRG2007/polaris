/**
 * After an update the desktop gateway is a new container, off every tailnet
 * connector's sealed network. Boot starts each running connector again, which
 * has the host daemon join the gateway to its network (`sealed_joiners` in
 * hostd's `networks.rs` holds that side); one that is off is left alone, and
 * one that is running is not pulled, so it is not recreated.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    support: "ready" as string,
    failRead: false,
    states: new Map<string, string>(),
    started: [] as { id: string; pull: string | undefined }[],
    paths: [] as {
        id: string;
        name: string;
        kind: string;
        config: unknown;
        encryptedSecret: null;
        secretNonce: null;
        secretKeyId: null;
    }[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        remoteNetworkPath: {
            findMany: vi.fn(async () => {
                if (state.failRead) throw new Error("database unavailable");
                return state.paths;
            })
        }
    }
}));

vi.mock("@/lib/remote-desktops-tailnet", () => ({
    tailnetSupport: () => state.support,
    connectorStatus: async (id: string) => ({ state: state.states.get(id) ?? "off" }),
    connectorHostname: (name: string) => `polaris-${name}`,
    startConnector: async (id: string, _settings: unknown, pull?: string) =>
        void state.started.push({ id, pull })
}));

const path = (id: string) => ({
    id,
    name: id,
    kind: "tailscale",
    config: {},
    encryptedSecret: null,
    secretNonce: null,
    secretKeyId: null
});

describe("bringing connectors back within the gateway's reach", () => {
    beforeEach(() => {
        state.support = "ready";
        state.failRead = false;
        state.states.clear();
        state.started = [];
        state.paths = [path("a"), path("b"), path("c")];
    });

    it("starts every connector that is up again, without pulling, and leaves one that is off or stopped", async () => {
        state.states.set("a", "connected").set("b", "off").set("c", "stopped");
        const { rejoinTailnetConnectors } = await import("@/lib/remote-desktops-host");
        await rejoinTailnetConnectors();
        expect(state.started).toEqual([{ id: "a", pull: "missing" }]);
    });

    it("does nothing where this Polaris cannot run a connector", async () => {
        state.support = "limited";
        state.states.set("a", "connected");
        const { rejoinTailnetConnectors } = await import("@/lib/remote-desktops-host");
        await rejoinTailnetConnectors();
        expect(state.started).toEqual([]);
    });

    it("logs and does not throw when the paths cannot be read", async () => {
        state.failRead = true;
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const { rejoinTailnetConnectors } = await import("@/lib/remote-desktops-host");
        await expect(rejoinTailnetConnectors()).resolves.toBeUndefined();
        expect(logged).toHaveBeenCalled();
        expect(state.started).toEqual([]);
        logged.mockRestore();
    });
});

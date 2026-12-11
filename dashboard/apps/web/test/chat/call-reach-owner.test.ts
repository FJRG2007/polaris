/**
 * The call-port tick: a TCP answer from outside is confirmed only when the same
 * public address does not turn out to lead to another machine.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
const owner = vi.fn<() => Promise<"this" | "other" | "unknown">>();
const tcp = vi.fn<() => Promise<boolean>>();

vi.mock("@/lib/host-address", () => ({ getHostLanIp: async () => "192.168.1.20" }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void settings.set(key, value)
}));
vi.mock("@/lib/chat/call-server", () => ({
    callServer: async () => ({ shipped: true }),
    answering: async () => true
}));
vi.mock("@/lib/net/port-probe", () => ({
    probeTcpPort: () => tcp(),
    publicProbeHost: async () => "203.0.113.7"
}));
vi.mock("@/lib/chat/call-address-watch", () => ({
    callAddressFacts: async () => ({ current: "203.0.113.7", startedAt: null, stale: false, relayed: false })
}));
vi.mock("@/lib/net/address-owner", () => ({ addressOwner: () => owner() }));

const { readCallPorts, forgetProbe } = await import("@/lib/chat/call-reach");

beforeEach(() => {
    settings.clear();
    forgetProbe();
    owner.mockReset();
    tcp.mockResolvedValue(true);
});

describe("confirming the call ports", () => {
    it("confirms when the address signs as this Polaris", async () => {
        owner.mockResolvedValue("this");
        expect(await readCallPorts(true)).toMatchObject({ confirmed: true, otherMachine: false });
    });

    it("keeps the old positive-evidence answer when who answers cannot be asked", async () => {
        owner.mockResolvedValue("unknown");
        expect(await readCallPorts(true)).toMatchObject({ confirmed: true });
    });

    it("does not confirm a forward that leads to another machine, and keeps saying so between knocks", async () => {
        owner.mockResolvedValue("other");
        expect(await readCallPorts(true)).toMatchObject({ confirmed: false, otherMachine: true });
        expect(settings.size).toBe(0);
        expect(await readCallPorts(true)).toMatchObject({ confirmed: false, otherMachine: true });
        expect(owner).toHaveBeenCalledTimes(1);
    });

    it("never asks who answers when nothing answered", async () => {
        owner.mockReset();
        tcp.mockResolvedValue(false);
        expect(await readCallPorts(true)).toMatchObject({ confirmed: false, otherMachine: false });
        expect(owner).not.toHaveBeenCalled();
    });
});

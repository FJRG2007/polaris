import { describe, expect, it } from "vitest";
import * as direct from "@polaris-app/remote-desktops/src/model/direct";

const TARGET = { protocol: "rdp", host: "100.100.1.2", port: 3389 } as const;

function memoryStorage() {
    const items = new Map<string, string>();
    return {
        items,
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, value),
        removeItem: (key: string) => void items.delete(key)
    };
}

function bridge(probe: direct.DirectBridge["probe"], open: direct.DirectBridge["open"]): direct.DirectBridge {
    return { probe, open };
}

describe("the remembered route", () => {
    it("stays per computer and forgets itself on the server route", () => {
        const storage = memoryStorage();
        expect(direct.readRoute("a", storage)).toBe("server");
        direct.saveRoute("a", "local", storage);
        expect(storage.items.get(direct.routeKey("a"))).toBe("local");
        expect(direct.readRoute("a", storage)).toBe("local");
        expect(direct.readRoute("b", storage)).toBe("server");
        direct.saveRoute("a", "server", storage);
        expect(storage.items.size).toBe(0);
    });

    it("falls back to the server when storage throws", () => {
        const broken = {
            getItem: () => {
                throw new Error("denied");
            },
            setItem: () => {
                throw new Error("quota");
            },
            removeItem: () => {
                throw new Error("denied");
            }
        };
        expect(direct.readRoute("a", broken)).toBe("server");
        expect(() => direct.saveRoute("a", "local", broken)).not.toThrow();
        expect(direct.readRoute("a", null)).toBe("server");
    });
});

describe("directBridge", () => {
    it("is the app's bridge only when it can probe and open", () => {
        const app = bridge(async () => ({ reachable: true, ms: 1 }), async () => ({ ok: false, error: "failed" }));
        expect(direct.directBridge({ polarisDesktop: { remoteDesktop: app } })).toBe(app);
        expect(direct.directBridge({ polarisDesktop: { remoteDesktop: { probe: () => null } } })).toBeNull();
        expect(direct.directBridge({ polarisDesktop: {} })).toBeNull();
        expect(direct.directBridge({})).toBeNull();
        expect(direct.directBridge(undefined)).toBeNull();
    });
});

describe("directTarget", () => {
    it("reads host and port, IPv6 included", () => {
        expect(direct.directTarget("rdp", "100.100.1.2:3389")).toEqual(TARGET);
        expect(direct.directTarget("vnc", "[fd7a::1]:5900")).toEqual({ protocol: "vnc", host: "fd7a::1", port: 5900 });
        expect(direct.directTarget("vnc", "desk.example.com:5901")).toEqual({ protocol: "vnc", host: "desk.example.com", port: 5901 });
    });

    it("refuses a missing or bad port, no host, or another protocol", () => {
        for (const [protocol, destination] of [
            ["rdp", "100.100.1.2"],
            ["rdp", "100.100.1.2:0"],
            ["rdp", "100.100.1.2:70000"],
            ["rdp", "100.100.1.2:33a"],
            ["rdp", ":3389"],
            ["ssh", "100.100.1.2:22"]
        ]) {
            expect(direct.directTarget(protocol, destination)).toBeNull();
        }
    });
});

describe("shouldTryDirect", () => {
    it("tries once, only for an unreachable server route with the app present", () => {
        expect(direct.shouldTryDirect({ failure: "unreachable", hasBridge: true, local: false })).toBe(true);
        expect(direct.shouldTryDirect({ failure: "unreachable", hasBridge: true, local: true })).toBe(false);
        expect(direct.shouldTryDirect({ failure: "unreachable", hasBridge: false, local: false })).toBe(false);
        expect(direct.shouldTryDirect({ failure: "auth", hasBridge: true, local: false })).toBe(false);
        expect(direct.shouldTryDirect({ failure: null, hasBridge: true, local: false })).toBe(false);
    });
});

describe("reachableDirect and openDirect", () => {
    const refused = async () => ({ ok: false, error: "failed" }) as const;

    it("says whether this computer reaches the target", async () => {
        expect(await direct.reachableDirect(bridge(async () => ({ reachable: true, ms: 4 }), refused), TARGET)).toBe(true);
        expect(await direct.reachableDirect(bridge(async () => ({ reachable: false, reason: "timeout" }), refused), TARGET)).toBe(false);
        expect(await direct.reachableDirect(bridge(() => Promise.reject(new Error("gone")), refused), TARGET)).toBe(false);
    });

    it("hands back a loopback address and ticket, nothing else", async () => {
        const probe = async () => ({ reachable: true, ms: 1 }) as const;
        const opened = bridge(probe, async () => ({ ok: true, url: "ws://127.0.0.1:49152/rdp", token: "t" }));
        expect(await direct.openDirect(opened, TARGET)).toEqual({ url: "ws://127.0.0.1:49152/rdp", token: "t" });
        const elsewhere = bridge(probe, async () => ({ ok: true, url: "wss://polaris.example.com/rdp", token: "t" }));
        expect(await direct.openDirect(elsewhere, TARGET)).toBeNull();
        const noTicket = bridge(probe, async () => ({ ok: true, url: "ws://127.0.0.1:49152/vnc", token: "" }));
        expect(await direct.openDirect(noTicket, TARGET)).toBeNull();
        expect(await direct.openDirect(bridge(probe, refused), TARGET)).toBeNull();
        expect(await direct.openDirect(bridge(probe, () => Promise.reject(new Error("gone"))), TARGET)).toBeNull();
    });
});

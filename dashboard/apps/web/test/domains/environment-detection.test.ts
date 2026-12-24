/**
 * Where the box Polaris runs on lives - cloud VM, VPS, home LAN, carrier NAT.
 *
 * The outcome this guards against is a confident wrong answer: a VPS whose
 * dashboard only sees its docker bridge used to be "detected" as a home LAN.
 * So what is asserted is that only a conclusive signal names an environment,
 * and that anything else - the limited edition, an old host daemon, an address
 * that proves nothing - is "unknown" rather than a guess.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => store.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => {
        if (value === null) store.delete(key);
        else store.set(key, value);
    }
}));
vi.mock("@/lib/domain-service", () => ({
    deployBase: async () => null,
    duckdnsConfigured: async () => false,
    getPublicIp: async () => "172.18.0.5"
}));
vi.mock("@/lib/domain-zones", () => ({
    deployZoneBase: async () => null,
    zoneDnsVerified: async () => false
}));

/** What the host daemon answers: whether there is one, and the host's addresses
 *  (null is a daemon that predates the endpoint). */
let hostd: { configured: boolean; addresses: string[] | null } = {
    configured: true,
    addresses: null
};
let hostdCalls = 0;
vi.mock("@polaris/hostd-client", () => ({
    HostdClient: class {
        async configured() {
            return hostd.configured;
        }
        async hostAddresses() {
            hostdCalls += 1;
            return hostd.addresses;
        }
    }
}));

/** Whether a cloud metadata service answers on the link-local address. */
let metadata = false;

const { classifyEnvironment, detectLocalEnvironment, getLocalEnvironment } = await import(
    "../../src/lib/network-service"
);

const PUBLIC = "203.0.113.7";

/** A public address the echo services reported a moment ago, so no probe runs. */
function seenAs(ip: string) {
    store.set("network.detectedPublicIp", ip);
    store.set("network.detectedPublicIpAt", String(Date.now()));
}

beforeEach(() => {
    store.clear();
    hostdCalls = 0;
    metadata = false;
    hostd = { configured: true, addresses: null };
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
            if (String(url).startsWith("http://169.254.169.254/") && metadata)
                return new Response("", { status: 401 });
            throw new Error("unreachable");
        })
    );
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("classifyEnvironment", () => {
    const base = { metadata: false, hostAddresses: null, externalIp: PUBLIC, reachCgnat: false };

    it("calls a host that holds its external address on an interface a VPS", () => {
        expect(
            classifyEnvironment({ ...base, hostAddresses: ["172.17.0.1", PUBLIC] })
        ).toBe("vps");
        expect(
            classifyEnvironment({
                ...base,
                externalIp: "2001:DB8::1",
                hostAddresses: ["10.0.0.2", "2001:db8::1"]
            })
        ).toBe("vps");
    });

    it("calls a host with only private addresses, seen as another one, a home LAN", () => {
        expect(
            classifyEnvironment({ ...base, hostAddresses: ["192.168.1.20", "172.17.0.1"] })
        ).toBe("home-nat");
    });

    it("calls a carrier-NAT address, or an inbound verdict saying so, CGNAT", () => {
        expect(
            classifyEnvironment({
                ...base,
                externalIp: "100.64.10.3",
                hostAddresses: ["192.168.1.20"]
            })
        ).toBe("home-cgnat");
        expect(
            classifyEnvironment({ ...base, reachCgnat: true, hostAddresses: ["192.168.1.20"] })
        ).toBe("home-cgnat");
    });

    it("calls a host whose metadata service answers a cloud VM", () => {
        expect(classifyEnvironment({ ...base, metadata: true })).toBe("cloud");
    });

    it("answers unknown when nothing conclusive was observed", () => {
        expect(classifyEnvironment(base)).toBe("unknown");
        expect(classifyEnvironment({ ...base, hostAddresses: [] })).toBe("unknown");
        expect(
            classifyEnvironment({ ...base, externalIp: null, hostAddresses: ["192.168.1.20"] })
        ).toBe("unknown");
        // A public address on the host that is not the one the internet sees. A
        // routable one: the documentation ranges count as reserved, not public.
        expect(
            classifyEnvironment({ ...base, hostAddresses: ["9.9.9.9", "10.0.0.2"] })
        ).toBe("unknown");
    });
});

describe("detectLocalEnvironment", () => {
    it("detects a VPS from the host's interfaces though the dashboard sees a bridge", async () => {
        seenAs(PUBLIC);
        hostd.addresses = [PUBLIC, "172.17.0.1"];
        expect(await detectLocalEnvironment()).toBe("vps");
        const local = await getLocalEnvironment();
        expect(local.detected).toBe("vps");
        expect(local.confirmed).toBe(false);
    });

    it("answers unknown in the limited edition, never a home LAN", async () => {
        seenAs(PUBLIC);
        hostd = { configured: false, addresses: [PUBLIC] };
        expect(await detectLocalEnvironment()).toBe("unknown");
        expect(hostdCalls).toBe(0);
        expect((await getLocalEnvironment()).detected).toBe("unknown");
    });

    it("answers unknown when the host daemon predates the endpoint", async () => {
        seenAs(PUBLIC);
        hostd.addresses = null;
        expect(await detectLocalEnvironment()).toBe("unknown");
    });

    it("detects a home LAN and a carrier NAT from the host's addresses", async () => {
        seenAs(PUBLIC);
        hostd.addresses = ["192.168.1.20"];
        expect(await detectLocalEnvironment(false)).toBe("home-nat");
        store.clear();
        seenAs("100.64.10.3");
        expect(await detectLocalEnvironment()).toBe("home-cgnat");
    });

    it("detects a cloud VM from its metadata service", async () => {
        seenAs(PUBLIC);
        metadata = true;
        expect(await detectLocalEnvironment()).toBe("cloud");
    });

    it("re-evaluates a detection stored by the older rules", async () => {
        seenAs(PUBLIC);
        store.set("network.detectedEnvironment", "home-nat");
        store.set("network.detectedEnvironmentAt", String(Date.now()));
        store.set("network.detectedEnvironmentIp", PUBLIC);
        // An answered box reports the stored detection without probing: an old one
        // is not offered as a suggestion.
        store.set("network.environment", "vps");
        expect((await getLocalEnvironment()).detected).toBe("unknown");
        expect(hostdCalls).toBe(0);
        store.delete("network.environment");
        hostd.addresses = [PUBLIC];
        expect(await detectLocalEnvironment()).toBe("vps");
        expect(store.get("network.detectedEnvironmentVersion")).toBe("2");
    });

    it("reuses a detection while the address holds and runs again when it changes", async () => {
        seenAs(PUBLIC);
        hostd.addresses = [PUBLIC];
        expect(await detectLocalEnvironment()).toBe("vps");
        expect(hostdCalls).toBe(1);
        hostd.addresses = ["192.168.1.20"];
        expect(await detectLocalEnvironment()).toBe("vps");
        expect(hostdCalls).toBe(1);
        seenAs("198.51.100.9");
        expect(await detectLocalEnvironment()).toBe("home-nat");
        expect(hostdCalls).toBe(2);
    });
});

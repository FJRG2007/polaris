/**
 * Legs: the address Polaris takes on an isolated network, the DHCP pool that
 * leaves it out, the router records that carry the VLAN to the server's port,
 * and what happens when the host daemon is absent, old or refuses.
 */

import { describe, expect, it, vi } from "vitest";
import {
    legAddress,
    legSpecs,
    legsWaitingForPort,
    poolRanges,
    reachesByDefault,
    portsByMac,
    readPortHosts,
    serverPortByMac
} from "@/lib/router/equipment/legs";

const route = vi.hoisted(() => ({ sync: vi.fn(async (_networks: readonly string[]) => {}) }));
vi.mock("@/lib/router/equipment/leg-edge", () => ({ syncLegRoute: route.sync }));
import { applyLegs, detectServerPort, legNeighbors, type LegsDaemon } from "@/lib/router/equipment/leg-service";
import { desiredState, networkPlanSchema, type NetworkPlan } from "@/lib/router/equipment/networks";

const cameras = {
    id: "cam1",
    name: "Cameras",
    vlan: 40,
    cidr: "10.99.40.0/24",
    gateway: "10.99.40.1",
    dhcp: true,
    role: "iot",
    internet: false,
    accessPorts: [],
    wifi: null,
    polarisReach: true
} as const;

function plan(overrides: Record<string, unknown> = {}, network: Record<string, unknown> = {}) {
    return networkPlanSchema.parse({
        bridge: "bridge",
        trunkPorts: ["ether2"],
        serverPort: "ether5",
        networks: [{ ...cameras, ...network }],
        ...overrides
    });
}

const context = { polarisAddress: "192.0.2.10", hasLanList: true };

describe("the address Polaris takes", () => {
    it("is the first host after the router's, or the one chosen", () => {
        expect(legAddress({ ...cameras, polarisAddress: null })).toBe("10.99.40.2");
        expect(legAddress({ ...cameras, gateway: "10.99.40.2", polarisAddress: null })).toBe(
            "10.99.40.1"
        );
        expect(legAddress({ ...cameras, polarisAddress: "10.99.40.9" })).toBe("10.99.40.9");
        expect(legAddress({ ...cameras, polarisReach: false, polarisAddress: null })).toBeNull();
    });

    it("is reached by default on device networks, not guest ones", () => {
        expect(reachesByDefault("iot")).toBe(true);
        expect(reachesByDefault("guest")).toBe(false);
        expect(reachesByDefault("trusted")).toBe(false);
    });

    it("never falls inside the DHCP pool", () => {
        expect(poolRanges({ ...cameras, polarisAddress: null })).toBe("10.99.40.100-10.99.40.249");
        expect(poolRanges({ ...cameras, polarisAddress: "10.99.40.150" })).toBe(
            "10.99.40.100-10.99.40.149,10.99.40.151-10.99.40.249"
        );
        expect(poolRanges({ ...cameras, polarisAddress: "10.99.40.100" })).toBe(
            "10.99.40.101-10.99.40.249"
        );
        expect(poolRanges({ ...cameras, polarisReach: false, polarisAddress: null })).toBe(
            "10.99.40.100-10.99.40.249"
        );
    });

    it("is asked of the host as one leg per reached network", () => {
        const two = plan({
            networks: [
                cameras,
                {
                    ...cameras,
                    id: "g1",
                    vlan: 50,
                    cidr: "10.99.50.0/24",
                    gateway: "10.99.50.1",
                    polarisReach: false
                }
            ]
        });
        expect(legSpecs(two)).toEqual([{ vlan: 40, address: "10.99.40.2", prefix: 24, edge: true }]);
    });
});

describe("the plan", () => {
    it("lets a reached network wait for the server's port instead of refusing the plan", () => {
        const draft = { bridge: "bridge", trunkPorts: [], networks: [cameras] };
        const waiting = networkPlanSchema.parse(draft);
        expect(waiting.serverPort).toBeNull();
        expect(legSpecs(waiting)).toEqual([]);
        expect(legsWaitingForPort(waiting)).toEqual(["Cameras"]);
        expect(legsWaitingForPort({ ...waiting, serverPort: "ether5" })).toEqual([]);
        const [vlan] = desiredState(waiting, context).owned.filter(
            (one) => one.menu === "/interface/bridge/vlan"
        );
        expect(vlan?.fields.tagged).toBe("bridge");
    });

    it("keeps the server's port out of the networks' own ports, and lets it share a trunk", () => {
        // The server and an access point behind one switch: the same router port.
        const draft = {
            bridge: "bridge",
            trunkPorts: ["ether5"],
            serverPort: "ether5",
            networks: []
        };
        expect(networkPlanSchema.safeParse(draft).success).toBe(true);
        const access = { ...cameras, accessPorts: ["ether5"] };
        expect(networkPlanSchema.safeParse(plan({ networks: [] })).success).toBe(true);
        expect(
            networkPlanSchema.safeParse({
                bridge: "bridge",
                trunkPorts: [],
                serverPort: "ether5",
                networks: [access]
            }).success
        ).toBe(false);
    });

    it("refuses a leg address outside the subnet or on the router's own", () => {
        const bad = (address: string) =>
            networkPlanSchema.safeParse({
                bridge: "bridge",
                trunkPorts: [],
                serverPort: "ether5",
                networks: [{ ...cameras, polarisAddress: address }]
            }).success;
        expect(bad("10.99.41.2")).toBe(false);
        expect(bad("10.99.40.1")).toBe(false);
        expect(bad("10.99.40.2")).toBe(true);
    });

    it("still reads a plan stored before legs existed", () => {
        const old = networkPlanSchema.parse({
            bridge: "bridge",
            trunkPorts: [],
            networks: [{ ...cameras, polarisReach: undefined }]
        });
        expect(old.serverPort).toBeNull();
        expect(old.networks[0]?.polarisReach).toBe(false);
    });
});

describe("the router records", () => {
    const records = (value: NetworkPlan, menu: string) =>
        desiredState(value, context).owned.filter((one) => one.menu === menu);

    it("tags the VLAN to the server's port, only for reached networks", () => {
        const [vlan] = records(plan(), "/interface/bridge/vlan");
        expect(vlan?.fields.tagged).toBe("bridge,ether2,ether5");
        const [off] = records(plan({}, { polarisReach: false }), "/interface/bridge/vlan");
        expect(off?.fields.tagged).toBe("bridge,ether2");
    });

    it("keeps Polaris's address out of the pool", () => {
        const [pool] = records(plan({}, { polarisAddress: "10.99.40.150" }), "/ip/pool");
        expect(pool?.fields.ranges).toBe("10.99.40.100-10.99.40.149,10.99.40.151-10.99.40.249");
    });

    it("lets devices reach the leg address and nothing wider", () => {
        const filter = records(plan(), "/ip/firewall/filter");
        const leg = filter.find((one) => one.key === "fw:cam1:leg");
        expect(leg?.fields).toEqual({
            chain: "forward",
            "in-interface": "vlan40-cam1",
            "dst-address": "10.99.40.2",
            action: "accept"
        });
        const order = filter.map((one) => one.key);
        expect(order.indexOf("fw:cam1:leg")).toBeLessThan(order.indexOf("fw:cam1:lan"));
        expect(filter.some((one) => one.key === "fw:cam1:internet")).toBe(true);
        expect(
            records(plan({}, { polarisReach: false }), "/ip/firewall/filter").some(
                (one) => one.key === "fw:cam1:leg"
            )
        ).toBe(false);
    });
});

describe("the server's port", () => {
    const hosts = [
        { "mac-address": "02:00:5E:00:53:01", "on-interface": "ether5" },
        { "mac-address": "02:00:5E:00:53:02", "on-interface": "ether3" },
        { "mac-address": "02:00:5E:00:53:03", "on-interface": "bridge", local: "true" }
    ];
    it("is found by MAC, ignoring case and the router's own addresses", () => {
        expect(serverPortByMac(hosts, "02:00:5e:00:53:01")).toBe("ether5");
        expect(serverPortByMac(hosts, "02:00:5E:00:53:03")).toBeNull();
        expect(serverPortByMac(hosts, "02:00:5E:00:53:99")).toBeNull();
    });

    function daemon(over: Partial<LegsDaemon> = {}): LegsDaemon {
        return {
            health: vi.fn(async () => ({})),
            setNetworkLegs: vi.fn(async () => ({ parent: "br0", mac: null, legs: [] })),
            networkLegs: vi.fn(async () => ({ mac: "02:00:5E:00:53:01" })),
            ...over
        };
    }

    it("is read through the daemon and the bridge host table", async () => {
        const router = {
            list: vi.fn(async (menu: string) => (menu === "/interface/bridge/host" ? hosts : []))
        };
        expect(await detectServerPort(router, [], daemon())).toEqual({
            port: "ether5",
            state: "ok"
        });
        expect(router.list).toHaveBeenCalledWith("/interface/bridge/host");
    });

    it("is found on a port that belongs to no bridge by the address learned there", async () => {
        const tables: Record<string, Record<string, string>[]> = {
            "/interface/bridge/host": [],
            "/interface": [
                { name: "ether9", type: "ether" },
                { name: "lab", type: "bridge" }
            ],
            "/ip/arp": [
                { "mac-address": "02:00:5E:00:53:01", interface: "ether9" },
                { "mac-address": "02:00:5E:00:53:02", interface: "lab" }
            ]
        };
        const router = { list: vi.fn(async (menu: string) => tables[menu] ?? []) };
        expect(await detectServerPort(router, [], daemon())).toEqual({
            port: "ether9",
            state: "ok"
        });
        // A bridge is not a port: what it learned says which one it is behind.
        expect(serverPortByMac(await readPortHosts(router), "02:00:5E:00:53:02")).toBeNull();
    });

    it("is never an internet port, however the router says it is one", async () => {
        const found = async (extra: Record<string, Record<string, string>[]>, lines?: string[]) => {
            const tables: Record<string, Record<string, string>[]> = {
                "/interface": [{ name: "ether1", type: "ether" }],
                "/ip/arp": [{ "mac-address": "02:00:5E:00:53:01", interface: "ether1" }],
                ...extra
            };
            const router = { list: async (menu: string) => tables[menu] ?? [] };
            return (await detectServerPort(router, lines, daemon())).port;
        };
        expect(await found({})).toBe("ether1");
        expect(await found({}, ["ether1"])).toBeNull();
        expect(
            await found({ "/interface/list/member": [{ list: "WAN", interface: "ether1" }] })
        ).toBeNull();
        expect(await found({ "/ip/dhcp-client": [{ interface: "ether1" }] })).toBeNull();
        expect(
            await found({ "/ip/dhcp-client": [{ interface: "ether1", disabled: "true" }] })
        ).toBe("ether1");
    });

    it("proposes a single port when none belongs to a bridge, and a bridge's before it", () => {
        const loose = [
            { "mac-address": "A", "on-interface": "ether8" },
            { "mac-address": "B", "on-interface": "ether9" }
        ];
        expect(portsByMac(loose, ["A", "B"])).toEqual(["ether8"]);
        const joined = { "mac-address": "C", "on-interface": "ether3", bridge: "lan" };
        expect(portsByMac([...loose, joined], ["A", "B", "C"])).toEqual(["ether3"]);
    });

    it("proposes only ports of one bridge", () => {
        const row = (mac: string, port: string, bridge: string) => ({
            "mac-address": mac,
            "on-interface": port,
            bridge
        });
        const seen = [
            row("A", "ether3", "lan"),
            row("B", "ether4", "lab"),
            row("C", "ether5", "lan")
        ];
        expect(portsByMac(seen, ["A", "B", "C"])).toEqual(["ether3", "ether5"]);
    });

    it("says when there is no daemon or an old one", async () => {
        const router = { list: vi.fn(async () => hosts) };
        expect(
            (await detectServerPort(router, [], daemon({ health: async () => null }))).state
        ).toBe("limited");
        expect(
            (await detectServerPort(router, [], daemon({ networkLegs: async () => null }))).state
        ).toBe("update");
        expect(router.list).not.toHaveBeenCalled();
    });
});

describe("applying legs on the host", () => {
    const reached = plan();
    const none = plan({ networks: [], serverPort: null });
    const daemon = (over: Partial<LegsDaemon> = {}): LegsDaemon => ({
        health: async () => ({}),
        setNetworkLegs: vi.fn(async () => ({})),
        networkLegs: async () => null,
        ...over
    });

    it("asks the daemon for the plan's legs", async () => {
        const one = daemon();
        expect(await applyLegs(reached, none, one)).toEqual({ state: "applied", detail: "" });
        expect(one.setNetworkLegs).toHaveBeenCalledWith([
            { vlan: 40, address: "10.99.40.2", prefix: 24, edge: true }
        ]);
    });

    it("removes them when the last reached network goes", async () => {
        const one = daemon();
        expect((await applyLegs(none, reached, one)).state).toBe("applied");
        expect(one.setNetworkLegs).toHaveBeenCalledWith([]);
    });

    it("does not touch the daemon when no network was or is reached", async () => {
        const one = daemon();
        expect((await applyLegs(none, none, one)).state).toBe("none");
        expect(one.setNetworkLegs).not.toHaveBeenCalled();
    });

    it("says what is missing when the port is not known, and still applies the rest", async () => {
        const waiting = plan({ serverPort: null });
        const one = daemon();
        expect(await applyLegs(waiting, none, one)).toEqual({
            state: "needsPort",
            detail: "Cameras"
        });
        expect(one.setNetworkLegs).not.toHaveBeenCalled();
        // A network that was reached and now waits is taken off the host.
        const cleared = daemon();
        expect((await applyLegs(waiting, reached, cleared)).state).toBe("needsPort");
        expect(cleared.setNetworkLegs).toHaveBeenCalledWith([]);
    });

    it("names the missing daemon, the old one, and a refusal", async () => {
        expect((await applyLegs(reached, none, daemon({ health: async () => null }))).state).toBe(
            "limited"
        );
        expect(
            (
                await applyLegs(
                    reached,
                    none,
                    daemon({ setNetworkLegs: async () => ({ update: true }) })
                )
            ).state
        ).toBe("update");
        const refused = await applyLegs(
            reached,
            none,
            daemon({
                setNetworkLegs: async () => {
                    throw new Error("10.99.40.2/24 overlaps a network this server is already on");
                }
            })
        );
        expect(refused.state).toBe("failed");
        expect(refused.detail).toBe("");
    });
});

describe("a guest network's portal", () => {
    it("asks the host for the portal's door only on a network that has one", () => {
        const plan = {
            serverPort: "ether5",
            networks: [
                { ...cameras, vlan: 40 },
                {
                    ...cameras,
                    id: "guests",
                    vlan: 41,
                    cidr: "10.99.41.0/24",
                    gateway: "10.99.41.1",
                    polarisReach: true,
                    portal: { mode: "both", access: "anyone", terms: "", sessionMinutes: 60, retentionDays: 30 }
                }
            ]
        } as unknown as Pick<NetworkPlan, "networks" | "serverPort">;
        const legs = legSpecs(plan);
        expect(legs.find((leg) => leg.vlan === 40)).not.toHaveProperty("portal");
        expect(legs.find((leg) => leg.vlan === 41)).toMatchObject({ address: "10.99.41.2", portal: true });
        expect(legs.find((leg) => leg.vlan === 41)).not.toHaveProperty("edge");
    });
});

describe("the https door to the server", () => {
    it("is asked for on device and trusted networks, never for guests", () => {
        for (const role of ["iot", "trusted"] as const)
            expect(legSpecs(plan({}, { role }))[0]).toMatchObject({ edge: true });
        expect(legSpecs(plan({}, { role: "guest" }))[0]).not.toHaveProperty("edge");
    });
});

describe("the neighbors a leg is told about", () => {
    it("keeps only clients on a leg, an online one winning its address", () => {
        const client = (mac: string, ip: string | null, online: boolean) => ({ mac, ip, online });
        expect(
            legNeighbors(
                [
                    client("C0:39:37:00:00:01", "10.77.0.112", true),
                    client("C0:39:37:00:00:02", "10.77.0.112", false),
                    client("C0:39:37:00:00:03", "192.168.1.20", true),
                    client("C0:39:37:00:00:04", null, true)
                ],
                [{ network: "10.77.0.0/24" }]
            )
        ).toEqual([{ address: "10.77.0.112", mac: "c0:39:37:00:00:01" }]);
    });
});

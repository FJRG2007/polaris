/**
 * The device list: the four sources joined on the MAC address, who is online, and
 * the paging, search and filters done over the joined list. Addresses are the
 * documentation ranges and the MACs invented.
 */

import { describe, expect, it } from "vitest";
import * as merge from "@/lib/router/equipment/clients/merge";
import { networkLabel } from "@/lib/router/equipment/clients/network-label";
import { durationSeconds } from "@/lib/router/equipment/firewall-time";

const NOW = Date.parse("2026-12-16T12:00:00.000Z");

const NETWORKS: merge.ClientNetwork[] = [
    { id: "home", name: "Home", vlan: 10, cidr: "192.0.2.0/25" },
    { id: "guest", name: "Guests", vlan: 20, cidr: "10.99.20.0/24" }
];

const lease = (mac: string, address: string, extra: Record<string, string> = {}) => ({
    ".id": "*1",
    "mac-address": mac,
    address,
    dynamic: "true",
    status: "bound",
    ...extra
});

function input(overrides: Partial<merge.MergeInput> = {}): merge.MergeInput {
    return {
        leases: [],
        arp: [],
        hosts: [],
        stations: [],
        networks: NETWORKS,
        known: {},
        now: NOW,
        ...overrides
    };
}

describe("mergeClients", () => {
    it("joins a lease, the ARP table and the bridge on the MAC address", () => {
        const [one, ...rest] = merge.mergeClients(
            input({
                leases: [lease("b8:27:eb:00:00:01", "192.0.2.20", { "host-name": "kitchen-pi" })],
                arp: [
                    {
                        address: "192.0.2.20",
                        "mac-address": "B8:27:EB:00:00:01",
                        interface: "vlan10",
                        status: "reachable"
                    }
                ],
                hosts: [{ "mac-address": "B8:27:EB:00:00:01", "on-interface": "ether4", vid: "10" }]
            })
        );
        expect(rest).toEqual([]);
        expect(one).toMatchObject({
            mac: "B8:27:EB:00:00:01",
            name: "kitchen-pi",
            vendor: "Raspberry Pi",
            ip: "192.0.2.20",
            online: true,
            path: { kind: "wired", port: "ether4", vlan: 10 },
            network: { id: "home", name: "Home" },
            fixed: false
        });
    });

    it("names a network Polaris did not make after the interface it was seen on", () => {
        const [one] = merge.mergeClients(
            input({
                arp: [
                    {
                        address: "172.31.0.9",
                        "mac-address": "AA:11:22:33:44:55",
                        interface: "bridge-lab",
                        status: "reachable"
                    }
                ]
            })
        );
        expect(one!.network).toEqual({
            id: "if:bridge-lab",
            name: "bridge-lab",
            vlan: null,
            cidr: null
        });
    });

    it("takes Wi-Fi from the access point, ahead of the port its traffic arrives on", () => {
        const [one] = merge.mergeClients(
            input({
                hosts: [{ "mac-address": "AA:11:22:33:44:56", "on-interface": "ether2" }],
                stations: [
                    {
                        mac: "aa:11:22:33:44:56",
                        name: "phone",
                        ip: "10.99.20.5",
                        ssid: "Guest Wi-Fi",
                        band: "5",
                        signal: -61,
                        bytes: 4096,
                        ap: { mac: "aa:00:00:00:00:01", name: "Hall AP" }
                    }
                ]
            })
        );
        expect(one).toMatchObject({
            name: "phone",
            ip: "10.99.20.5",
            online: true,
            bytes: 4096,
            network: { id: "guest" },
            path: { kind: "wifi", ap: "Hall AP", ssid: "Guest Wi-Fi", band: "5", signal: -61 }
        });
    });

    it("skips the router's own ports and entries that are not a MAC", () => {
        const all = merge.mergeClients(
            input({
                hosts: [
                    { "mac-address": "AA:11:22:33:44:57", "on-interface": "bridge", local: "true" },
                    { "mac-address": "garbage", "on-interface": "ether1" }
                ],
                leases: [{ ".id": "*2", address: "192.0.2.9" }]
            })
        );
        expect(all).toEqual([]);
    });

    it("lists a leased device nothing sees as offline, with the lease's last-seen as the time", () => {
        const [one] = merge.mergeClients(
            input({
                leases: [lease("AA:11:22:33:44:58", "192.0.2.30", { "last-seen": "1h30m" })]
            })
        );
        expect(one).toMatchObject({ online: false, path: null });
        expect(one!.lastSeen).toBe("2026-12-16T10:30:00.000Z");
    });

    it("does not call a stale ARP entry online", () => {
        const [one] = merge.mergeClients(
            input({
                arp: [
                    {
                        address: "192.0.2.31",
                        "mac-address": "AA:11:22:33:44:59",
                        interface: "vlan10",
                        status: "stale"
                    }
                ]
            })
        );
        expect(one!.online).toBe(false);
    });

    it("marks a fixed lease and ignores a disabled one", () => {
        const all = merge.mergeClients(
            input({
                leases: [
                    lease("AA:11:22:33:44:60", "192.0.2.40", { dynamic: "false" }),
                    lease("AA:11:22:33:44:61", "192.0.2.41", { disabled: "true" })
                ]
            })
        );
        expect(all).toHaveLength(1);
        expect(all[0]).toMatchObject({ fixed: true, ip: "192.0.2.40" });
    });

    it("shows the name an operator gave over the device's own, and keeps first and last seen", () => {
        const [one] = merge.mergeClients(
            input({
                leases: [lease("AA:11:22:33:44:62", "192.0.2.50", { "host-name": "android-9f" })],
                known: {
                    "AA:11:22:33:44:62": {
                        name: "Ana's phone",
                        firstSeen: "2026-11-01T08:00:00.000Z",
                        lastSeen: "2026-12-15T08:00:00.000Z"
                    }
                }
            })
        );
        expect(one).toMatchObject({
            name: "Ana's phone",
            customName: "Ana's phone",
            hostName: "android-9f",
            firstSeen: "2026-11-01T08:00:00.000Z",
            lastSeen: "2026-12-15T08:00:00.000Z"
        });
    });

    it("lists a device Polaris remembers when the router no longer does", () => {
        const [one] = merge.mergeClients(
            input({
                known: {
                    "AA:11:22:33:44:63": {
                        name: "Old printer",
                        firstSeen: "2026-10-01T00:00:00.000Z",
                        lastSeen: "2026-10-02T00:00:00.000Z"
                    }
                }
            })
        );
        expect(one).toMatchObject({ name: "Old printer", online: false, ip: null });
    });
});

describe("durationSeconds", () => {
    it("reads RouterOS durations", () => {
        expect(durationSeconds("1w2d3h4m5s")).toBe(604800 + 172800 + 10800 + 240 + 5);
        expect(durationSeconds("45s")).toBe(45);
        expect(durationSeconds("never")).toBeNull();
        expect(durationSeconds(undefined)).toBeNull();
    });
});

/** Ninety-five devices, half online, split over two networks and two ways of connecting. */
function crowd(): merge.Client[] {
    return Array.from({ length: 95 }, (_, index): merge.Client => {
        const id = String(index).padStart(2, "0");
        const hex = index.toString(16).padStart(2, "0").toUpperCase();
        return {
            mac: `AA:11:22:33:00:${hex}`,
            name: `device-${id}`,
            customName: "",
            hostName: `device-${id}`,
            vendor: null,
            privateMac: false,
            ip: `10.99.20.${index + 1}`,
            network: index % 2 === 0 ? NETWORKS[0]! : NETWORKS[1]!,
            path:
                index % 3 === 0
                    ? {
                          kind: "wifi",
                          ap: "Hall AP",
                          apMac: "aa:00:00:00:00:01",
                          ssid: "Home",
                          band: "5",
                          signal: -50
                      }
                    : { kind: "wired", port: `ether${(index % 8) + 1}`, vlan: null },
            online: index % 2 === 0,
            lastSeen: null,
            firstSeen: null,
            bytes: null,
            fixed: false,
            blocked: false,
            timeoutUntil: null,
            limit: null,
            ips: [`10.99.20.${index + 1}`],
            ip6: [],
            interface: null,
            restriction: null,
            policy: null,
            device: { kind: "unknown", os: null, model: null, basis: null },
            classId: "",
            lease: null,
            self: false
        };
    });
}

const ask = (query: Record<string, unknown> = {}) => merge.clientQuerySchema.parse(query);

describe("the query", () => {
    it("fills in a page and trims the search", () => {
        expect(ask({ q: "  pi  " })).toMatchObject({
            q: "pi",
            online: "all",
            via: "all",
            limit: 50
        });
    });

    it("refuses what is out of range or not one of the choices", () => {
        expect(() => ask({ limit: "0" })).toThrow();
        expect(() => ask({ limit: "500" })).toThrow();
        expect(() => ask({ online: "maybe" })).toThrow();
        expect(() => ask({ via: "radio" })).toThrow();
        expect(() => ask({ q: "x".repeat(65) })).toThrow();
    });

    it("reads numbers the way a query string sends them", () => {
        expect(ask({ limit: "25" }).limit).toBe(25);
    });
});

describe("pageClients", () => {
    it("walks every device exactly once, in order, by cursor", () => {
        const all = crowd();
        const seen: string[] = [];
        let cursor = "";
        for (let pages = 0; pages < 10; pages += 1) {
            const page = merge.pageClients(all, ask({ limit: 40, cursor }));
            expect(page.matching).toBe(95);
            seen.push(...page.items.map((one) => one.mac));
            if (page.next === null) break;
            cursor = page.next;
        }
        expect(seen).toHaveLength(95);
        expect(new Set(seen).size).toBe(95);
        expect(seen[0]).toBe("AA:11:22:33:00:00");
        expect(seen.at(-1)).toBe("AA:11:22:33:00:5E");
    });

    it("has no next page when the last one is full", () => {
        const page = merge.pageClients(crowd().slice(0, 10), ask({ limit: 10 }));
        expect(page.items).toHaveLength(10);
        expect(page.next).toBeNull();
    });

    it("filters on the server and counts what matched over all pages", () => {
        const page = merge.pageClients(
            crowd(),
            ask({ online: "online", via: "wifi", network: "home", limit: 5 })
        );
        // Multiples of 6 are even (online, Home) and of 3 (Wi-Fi): 0, 6 ... 90.
        expect(page.matching).toBe(16);
        expect(page.items).toHaveLength(5);
        expect(page.total).toBe(95);
        expect(page.online).toBe(48);
        expect(page.items.every((one) => one.online && one.path?.kind === "wifi")).toBe(true);
    });

    it("searches name, address, MAC in any notation, port and network", () => {
        const all = crowd();
        const find = (q: string) => merge.pageClients(all, ask({ q })).items.map((one) => one.name);
        expect(find("device-07")).toEqual(["device-07"]);
        expect(find("10.99.20.8")).toContain("device-07");
        expect(find("aa1122330003")).toEqual(["device-03"]);
        expect(find("AA:11:22:33:00:03")).toEqual(["device-03"]);
        expect(find("guests")).toHaveLength(47);
        expect(find("nothing like it")).toEqual([]);
    });

    it("keeps paging inside a search", () => {
        const first = merge.pageClients(crowd(), ask({ q: "hall ap", limit: 10 }));
        expect(first.matching).toBe(32);
        const second = merge.pageClients(
            crowd(),
            ask({ q: "hall ap", limit: 10, cursor: first.next! })
        );
        expect(second.items[0]!.name > first.items.at(-1)!.name).toBe(true);
    });

    it("lists the networks devices are on, for the filter", () => {
        expect(merge.networkChoices(crowd()).map((one) => one.id)).toEqual(["guest", "home"]);
    });

    it("labels a device by name, then maker, then address", () => {
        const base = crowd()[0]!;
        expect(merge.labelOf({ ...base, name: "", vendor: "Sonos" })).toBe("Sonos");
        expect(merge.labelOf({ ...base, name: "", vendor: null })).toBe(base.mac);
    });
});

describe("holdsAddress", () => {
    const client = { ip: "10.99.20.5", ips: ["10.99.20.5", "10.99.20.6"], ip6: ["2001:db8:1::20"] };

    it("knows every address of a device, however it is written", () => {
        for (const address of [
            "10.99.20.5",
            "10.99.20.6",
            "::ffff:10.99.20.6",
            "2001:DB8:1:0:0:0:0:20"
        ])
            expect(merge.holdsAddress(client, address)).toBe(true);
        for (const address of ["10.99.20.7", "2001:db8:1::21", "", null, undefined])
            expect(merge.holdsAddress(client, address)).toBe(false);
    });
});

describe("the router's internet side", () => {
    const arp = (address: string, mac: string, iface: string) => ({
        address,
        "mac-address": mac,
        interface: iface,
        status: "reachable"
    });
    const wired = input({
        outside: ["ether2"],
        bridges: ["bridge-lan"],
        leases: [lease("b8:27:eb:00:00:01", "192.0.2.20")],
        arp: [
            arp("192.0.2.20", "B8:27:EB:00:00:01", "bridge-lan"),
            arp("198.51.100.1", "B8:27:EB:00:00:09", "ether2"),
            arp("198.51.100.7", "B8:27:EB:00:00:0A", "ether2")
        ],
        hosts: [{ "mac-address": "B8:27:EB:00:00:01", "on-interface": "ether4" }]
    });

    it("marks what is only seen on a provider-facing port", () => {
        const all = merge.mergeClients(wired);
        const line = all.filter((one) => one.line).map((one) => one.mac);
        expect(line.sort()).toEqual(["B8:27:EB:00:00:09", "B8:27:EB:00:00:0A"]);
        expect(all.find((one) => one.mac === "B8:27:EB:00:00:01")?.line).toBe(false);
    });

    it("never calls a device on a port of the router's own a line device", () => {
        const all = merge.mergeClients({
            ...wired,
            hosts: [{ "mac-address": "B8:27:EB:00:00:09", "on-interface": "ether3" }]
        });
        expect(all.find((one) => one.mac === "B8:27:EB:00:00:09")?.line).toBe(false);
    });

    it("leaves them out of the page unless asked, and out of the counts", () => {
        const all = merge.mergeClients(wired);
        const query = (internet: string) => merge.clientQuerySchema.parse({ internet });
        const hidden = merge.pageClients(all, query("false"));
        expect(hidden.items.map((one) => one.mac)).toEqual(["B8:27:EB:00:00:01"]);
        expect(hidden).toMatchObject({ total: 1, matching: 1, online: 1 });
        const shown = merge.pageClients(all, query("true"));
        expect(shown).toMatchObject({ total: 3, matching: 3 });
        expect(merge.clientQuerySchema.parse({}).internet).toBe(false);
    });

    it("offers no network for the line in the filter", () => {
        const names = merge.networkChoices(merge.mergeClients(wired)).map((one) => one.id);
        expect(names).toEqual(["home"]);
    });

    it("never says a device is online and not connected at once", () => {
        for (const one of merge.mergeClients(wired))
            expect(one.online && one.path === null).toBe(false);
    });

    it("keeps a saved line device hidden once it has left the ARP table", () => {
        const all = merge.mergeClients(
            input({
                outside: ["ether2"],
                known: {
                    "B8:27:EB:00:00:09": {
                        name: "",
                        firstSeen: "2026-01-01T00:00:00.000Z",
                        lastSeen: "2026-01-02T00:00:00.000Z",
                        line: true
                    }
                }
            })
        );
        expect(all.find((one) => one.mac === "B8:27:EB:00:00:09")).toMatchObject({
            line: true,
            online: false
        });
    });

    it("places a device in no port table by its network, never as wired", () => {
        const all = merge.mergeClients(
            input({
                bridges: ["bridge-lan"],
                arp: [arp("10.77.0.5", "B8:27:EB:00:00:05", "bridge-lan")]
            })
        );
        const one = all.find((client) => client.mac === "B8:27:EB:00:00:05")!;
        expect(one.path).toEqual({ kind: "seen", interface: "bridge-lan" });
        const wiredOnly = merge.pageClients(all, merge.clientQuerySchema.parse({ via: "wired" }));
        expect(wiredOnly.items).toHaveLength(0);
    });

    it("works out the provider-facing ports from the lines, the WAN list and DHCP clients", () => {
        expect(
            merge
                .outsidePorts({
                    lines: ["ether1"],
                    members: [
                        { list: "WAN", interface: "ether2" },
                        { list: "wan", interface: "ether5", disabled: "true" },
                        { list: "LAN", interface: "ether3" }
                    ],
                    dhcpClients: [
                        { interface: "ether6" },
                        { interface: "ether7", disabled: "true" }
                    ]
                })
                .sort()
        ).toEqual(["ether1", "ether2", "ether6"]);
    });
});

describe("a network's name", () => {
    const own = "Main network";
    const arp = [
        {
            address: "10.77.0.5",
            "mac-address": "B8:27:EB:00:00:05",
            interface: "bridge-lan",
            status: "reachable"
        },
        {
            address: "10.78.0.5",
            "mac-address": "B8:27:EB:00:00:06",
            interface: "vlan78",
            status: "reachable"
        }
    ];

    it("names the router's own bridge for people and keeps the interface beside it", () => {
        const [lan, other] = merge.mergeClients(input({ arp, bridges: ["bridge-lan"] }));
        expect(lan!.network).toMatchObject({
            id: "if:bridge-lan",
            name: "bridge-lan",
            native: true
        });
        expect(networkLabel(lan!.network!, own)).toBe(own);
        expect(other!.network?.native).toBeUndefined();
        expect(networkLabel(other!.network!, own)).toBe("vlan78");
    });

    it("keeps a plan network's own name", () => {
        expect(networkLabel(NETWORKS[0]!, own)).toBe("Home");
    });
});

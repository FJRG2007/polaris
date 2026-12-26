/**
 * The advanced options of a network: DHCP range, lease time, DNS, domain, time
 * server, fixed addresses and the Wi-Fi band, hidden name and isolation. Plans
 * saved before they existed parse with defaults and render the records they
 * always did. Pure plus recorded replies; no hardware.
 */

import * as fx from "./fixtures/replay";
import { describe, expect, it } from "vitest";
import { diff } from "@/lib/router/equipment/reconcile";
import { UnifiController } from "@/lib/router/equipment/unifi";
import { applyToController } from "@/lib/router/equipment/network-service";
import {
    desiredState,
    leaseTime,
    networkPlanSchema,
    normalizeMac,
    type NetworkPlan
} from "@/lib/router/equipment/networks";

const base = {
    id: "lan1",
    name: "Office",
    vlan: 20,
    cidr: "10.99.20.0/24",
    gateway: "10.99.20.1",
    dhcp: true,
    role: "trusted",
    internet: true,
    accessPorts: [],
    wifi: { ssid: "Office Wi-Fi", security: "wpa2wpa3" }
};
const context = { polarisAddress: null, hasLanList: true };

function planWith(extra: Record<string, unknown>, wifi: Record<string, unknown> = {}) {
    return networkPlanSchema.safeParse({
        bridge: "bridge",
        trunkPorts: ["ether5"],
        networks: [{ ...base, ...extra, wifi: { ...base.wifi, ...wifi } }]
    });
}

function parsed(extra: Record<string, unknown>, wifi: Record<string, unknown> = {}): NetworkPlan {
    const result = planWith(extra, wifi);
    if (!result.success) throw new Error(JSON.stringify(result.error.issues));
    return result.data;
}

const fields = (plan: NetworkPlan, menu: string) =>
    desiredState(plan, context).owned.filter((one) => one.menu === menu);

describe("a plan saved before the advanced options", () => {
    const old = parsed({});
    const [network] = old.networks;

    it("parses with every default", () => {
        expect(network).toMatchObject({
            pool: null,
            leaseMinutes: 30,
            dnsServers: [],
            domain: "",
            ntpServer: "",
            reservations: [],
            wifi: { bands: [], hidden: false, isolation: false }
        });
    });

    it("renders the usual range, the router as DNS and no lease record", () => {
        expect(fields(old, "/ip/pool")[0]!.fields.ranges).toBe("10.99.20.100-10.99.20.249");
        expect(fields(old, "/ip/dhcp-server/network")[0]!.fields).toMatchObject({
            "dns-server": "10.99.20.1",
            domain: "",
            "ntp-server": ""
        });
        expect(fields(old, "/ip/dhcp-server")[0]!.fields["lease-time"]).toBe("30m");
        expect(fields(old, "/ip/dhcp-server/lease")).toEqual([]);
    });
});

describe("the DHCP options of a network", () => {
    it("writes a chosen range, lease time, DNS servers, domain and time server", () => {
        const plan = parsed({
            pool: { first: "10.99.20.100", last: "10.99.20.150" },
            leaseMinutes: 1440,
            dnsServers: ["192.0.2.53", "192.0.2.54"],
            domain: "Office.Lan",
            ntpServer: "192.0.2.123"
        });
        expect(fields(plan, "/ip/pool")[0]!.fields.ranges).toBe("10.99.20.100-10.99.20.150");
        expect(fields(plan, "/ip/dhcp-server")[0]!.fields["lease-time"]).toBe("1d");
        expect(fields(plan, "/ip/dhcp-server/network")[0]!.fields).toMatchObject({
            "dns-server": "192.0.2.53,192.0.2.54",
            domain: "office.lan",
            "ntp-server": "192.0.2.123"
        });
    });

    it("writes lease times in the unit RouterOS reports them in", () => {
        expect([1, 30, 60, 90, 240, 1440, 10080, 43200].map(leaseTime)).toEqual([
            "1m",
            "30m",
            "1h",
            "90m",
            "4h",
            "1d",
            "7d",
            "30d"
        ]);
    });

    it("refuses a lease outside one minute to thirty days", () => {
        expect(planWith({ leaseMinutes: 0 }).success).toBe(false);
        expect(planWith({ leaseMinutes: 43201 }).success).toBe(false);
        expect(planWith({ leaseMinutes: 1.5 }).success).toBe(false);
    });

    it("refuses a range outside the subnet or backwards", () => {
        const issue = (pool: { first: string; last: string }) =>
            planWith({ pool }).error?.issues[0]?.message;
        expect(issue({ first: "10.99.21.5", last: "10.99.20.50" })).toBe("poolOutside");
        expect(issue({ first: "10.99.20.90", last: "10.99.20.20" })).toBe("poolOrder");
        expect(issue({ first: "10.99.20.0", last: "10.99.20.50" })).toBe("poolOutside");
    });

    it("refuses a range that holds the router's own address", () => {
        expect(
            planWith({ gateway: "10.99.20.60", pool: { first: "10.99.20.50", last: "10.99.20.70" } })
                .error?.issues[0]?.message
        ).toBe("poolGateway");
    });

    it("refuses bad DNS and time servers, more DNS servers than an option holds, and a bad domain", () => {
        expect(planWith({ dnsServers: ["not-an-address"] }).success).toBe(false);
        const servers = (count: number) =>
            Array.from({ length: count }, (_, index) => `192.0.2.${index + 1}`);
        // DHCP option 6 holds 255 bytes: 63 addresses.
        expect(planWith({ dnsServers: servers(63) }).success).toBe(true);
        expect(planWith({ dnsServers: servers(64) }).success).toBe(false);
        expect(planWith({ ntpServer: "pool.example" }).success).toBe(false);
        expect(planWith({ domain: "bad domain!" }).success).toBe(false);
        expect(planWith({ domain: "", ntpServer: "" }).success).toBe(true);
    });
});

describe("fixed addresses", () => {
    const plan = parsed({
        reservations: [
            { mac: "02-00-5e-10-00-01", address: "10.99.20.40" },
            { mac: "02:00:5E:10:00:02", address: "10.99.20.41" }
        ]
    });

    it("normalizes a MAC address to the way RouterOS reports it", () => {
        expect(normalizeMac("02-00-5e-10-00-01")).toBe("02:00:5E:10:00:01");
        expect(normalizeMac("02005e100001")).toBe("02:00:5E:10:00:01");
        expect(plan.networks[0]!.reservations[0]!.mac).toBe("02:00:5E:10:00:01");
    });

    it("becomes one lease per device on the network's own DHCP server", () => {
        expect(fields(plan, "/ip/dhcp-server/lease")).toEqual([
            {
                menu: "/ip/dhcp-server/lease",
                key: "lease:lan1:02:00:5E:10:00:01",
                fields: {
                    server: "polaris-lan1",
                    "mac-address": "02:00:5E:10:00:01",
                    address: "10.99.20.40"
                }
            },
            {
                menu: "/ip/dhcp-server/lease",
                key: "lease:lan1:02:00:5E:10:00:02",
                fields: {
                    server: "polaris-lan1",
                    "mac-address": "02:00:5E:10:00:02",
                    address: "10.99.20.41"
                }
            }
        ]);
    });

    it("adds a new lease and removes one that left the plan, leaving the operator's alone", () => {
        const router = new Map([
            [
                "/ip/dhcp-server/lease",
                [
                    {
                        ".id": "*1",
                        comment: "polaris:lease:lan1:02:00:5E:10:00:09",
                        server: "polaris-lan1",
                        "mac-address": "02:00:5E:10:00:09",
                        address: "10.99.20.49"
                    },
                    { ".id": "*2", "mac-address": "02:00:5E:10:00:77", address: "10.99.20.77" }
                ]
            ]
        ]);
        const ops = diff(desiredState(plan, context), router).filter(
            (one) => one.menu === "/ip/dhcp-server/lease"
        );
        expect(ops.map((one) => one.kind)).toEqual(["remove", "add", "add"]);
        expect(ops[0]).toMatchObject({ id: "*1" });
    });

    it("removes leases before the DHCP server they belong to", () => {
        const router = new Map([
            ["/ip/dhcp-server", [{ ".id": "*3", comment: "polaris:net:lan1", name: "polaris-lan1" }]],
            [
                "/ip/dhcp-server/lease",
                [{ ".id": "*4", comment: "polaris:lease:lan1:02:00:5E:10:00:01" }]
            ]
        ]);
        const gone = desiredState({ ...plan, networks: [] }, context);
        const removed = diff(gone, router)
            .filter((one) => one.kind === "remove")
            .map((one) => one.menu);
        expect(removed.indexOf("/ip/dhcp-server/lease")).toBeLessThan(
            removed.indexOf("/ip/dhcp-server")
        );
    });

    it("refuses an address outside the subnet or the router's own", () => {
        const issue = (address: string) =>
            planWith({ reservations: [{ mac: "02:00:5E:10:00:01", address }] }).error?.issues[0]
                ?.message;
        expect(issue("10.98.0.5")).toBe("reservationOutside");
        expect(issue("10.99.20.1")).toBe("reservationOutside");
        expect(issue("10.99.20.255")).toBe("reservationOutside");
    });

    it("refuses a MAC address or an address listed twice, and a MAC that is not one", () => {
        const twice = planWith({
            reservations: [
                { mac: "02:00:5E:10:00:01", address: "10.99.20.40" },
                { mac: "02:00:5e:10:00:01", address: "10.99.20.41" },
                { mac: "02:00:5E:10:00:03", address: "10.99.20.40" }
            ]
        });
        expect(twice.error?.issues.map((one) => one.message)).toEqual(["macTaken", "addressTaken"]);
        expect(
            planWith({ reservations: [{ mac: "zz:00", address: "10.99.20.40" }] }).error?.issues[0]
                ?.message
        ).toBe("badMac");
    });

    it("takes more than the old 64, as many as the network has addresses", () => {
        const many = Array.from({ length: 65 }, (_, index) => ({
            mac: `02:00:5E:10:01:${index.toString(16).padStart(2, "0")}`,
            address: `10.99.20.${index + 2}`
        }));
        expect(planWith({ reservations: many }).success).toBe(true);
    });
});

describe("the Wi-Fi options of a network", () => {
    it("parses the bands, hidden name and isolation", () => {
        const wifi = parsed(
            {},
            { bands: ["5g", "6g"], hidden: true, isolation: true, security: "wpa3" }
        ).networks[0]!.wifi;
        expect(wifi).toMatchObject({ bands: ["5g", "6g"], hidden: true, isolation: true });
    });

    it("refuses 6 GHz without WPA3, an unknown band and a band twice", () => {
        expect(planWith({}, { bands: ["6g"] }).error?.issues[0]?.message).toBe("sixNeedsWpa3");
        expect(planWith({}, { bands: ["60g"] }).success).toBe(false);
        expect(planWith({}, { bands: ["5g", "5g"] }).success).toBe(false);
    });
});

describe("the Wi-Fi network sent to the controller", () => {
    async function sent(extra: Record<string, unknown>, wifi: Record<string, unknown>) {
        const transport = fx.replay(
            fx.on("POST", "/api/auth/login", { status: 404, body: "" }),
            fx.on("POST", "/api/login", { body: fx.enveloped([]), cookies: ["unifises=a"] }),
            fx.on("GET", "/rest/wlanconf", { body: fx.enveloped([]) }),
            fx.on("POST", "/rest/networkconf", {
                body: fx.enveloped([{ _id: "65a000000000000000000030" }])
            }),
            fx.on("POST", "/rest/wlanconf", {
                body: fx.enveloped([{ _id: "65a000000000000000000031" }])
            })
        );
        const controller = new UnifiController(
            {
                base: "https://192.0.2.5:8443",
                username: "u",
                password: "p",
                site: "default",
                unifiOs: null
            },
            transport
        );
        await applyToController(controller, parsed(extra, wifi), { lan1: "a-long-passphrase" }, {});
        const wlan = transport.sent.find(
            (one) => one.method === "POST" && one.url.endsWith("/rest/wlanconf")
        );
        return JSON.parse(wlan!.body!);
    }

    it("broadcasts on 2.4 and 5 GHz, visible and open to clients, by default", async () => {
        expect(await sent({}, {})).toMatchObject({
            wlan_bands: ["2g", "5g"],
            hide_ssid: false,
            l2_isolation: false
        });
    });

    it("carries the chosen bands, hidden name and client isolation", async () => {
        expect(
            await sent({}, { bands: ["5g", "6g"], hidden: true, isolation: true, security: "wpa3" })
        ).toMatchObject({
            wlan_bands: ["5g", "6g"],
            hide_ssid: true,
            l2_isolation: true,
            wpa3_support: true,
            wpa3_transition: false,
            pmf_mode: "required"
        });
    });
});

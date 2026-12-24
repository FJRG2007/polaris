/**
 * The Wi-Fi table's row: what its menu offers for a network in each state, the
 * switch, the plans each change comes to, the router's hours records, what deleting
 * says it stops, and the preview that is taken back when a change is refused.
 */

import { describe, expect, it, vi } from "vitest";
import type { UnifiController } from "@/lib/router/equipment/unifi";
import { closedWindows } from "@/lib/router/equipment/firewall-time";
import { applyToController } from "@/lib/router/equipment/network-service";
import { wifiRows, NO_WIFI_FILTER, type WifiNetwork } from "@/lib/router/equipment/wifi-rows";
import {
    blankNetwork,
    desiredState,
    networkSchema,
    wifiHoursRecords,
    type NetworkPlan,
    type RouterNetwork
} from "@/lib/router/equipment/networks";
import {
    deleteEffects,
    duplicateNetwork,
    optimistically,
    switchState,
    wifiRowMenu,
    withoutNetwork,
    withWifiEnabled,
    withWifiHours,
    type RowContext
} from "@/lib/router/equipment/wifi-row";

const HOURS = { days: ["mon", "tue", "wed", "thu", "fri"], from: "08:00", to: "22:00" } as const;
const CONTEXT: RowContext = { kept: true, busy: false, full: false, saved: true };

function network(
    patch: Partial<RouterNetwork> = {},
    wifi: Partial<NonNullable<RouterNetwork["wifi"]>> = {}
) {
    const base = blankNetwork(null, true);
    return {
        ...base,
        id: "home",
        name: "Home",
        ...patch,
        wifi: { ...base.wifi!, ssid: "Home", ...wifi }
    } as WifiNetwork;
}

const planOf = (...networks: RouterNetwork[]): NetworkPlan => ({
    bridge: "bridge",
    trunkPorts: ["ether5"],
    serverPort: null,
    networks
});

const ids = (target: WifiNetwork, context: RowContext = CONTEXT) =>
    wifiRowMenu(target, context).map((item) => item.id);
const itemOf = (target: WifiNetwork, id: string, context: RowContext = CONTEXT) =>
    wifiRowMenu(target, context).find((item) => item.id === id);

describe("row menu", () => {
    it("offers everything for a secured network that is on, in order", () => {
        expect(ids(network())).toEqual([
            "share",
            "password",
            "edit",
            "open",
            "pause",
            "schedule",
            "duplicate",
            "export",
            "devices",
            "disconnect",
            "changePassword",
            "delete"
        ]);
        expect(wifiRowMenu(network(), CONTEXT).every((item) => item.state === "enabled")).toBe(
            true
        );
    });

    it("does not export a network the router does not have yet, and says why", () => {
        expect(itemOf(network(), "export", { ...CONTEXT, saved: false })).toEqual({
            id: "export",
            state: "disabled",
            reason: "unsaved"
        });
    });

    it("has no item that moves the row: reordering is by dragging", () => {
        expect(ids(network()).some((id) => /^(up|down|move)/i.test(id))).toBe(false);
    });

    it("offers guests and codes only when the network has a portal", () => {
        expect(ids(network())).not.toContain("guests");
        const withPortal = network({
            portal: { mode: "codes" } as unknown as RouterNetwork["portal"]
        });
        expect(ids(withPortal)).toContain("guests");
    });

    it("says resume, not pause, for a network that is off, and refuses to disconnect it", () => {
        const off = network({}, { enabled: false });
        expect(ids(off)).toContain("resume");
        expect(ids(off)).not.toContain("pause");
        expect(itemOf(off, "disconnect")).toEqual({
            id: "disconnect",
            state: "disabled",
            reason: "off"
        });
    });

    it("leaves out the password items of an open network", () => {
        const open = network({}, { security: "open" });
        expect(ids(open)).not.toContain("share");
        expect(ids(open)).not.toContain("password");
        expect(ids(open)).not.toContain("changePassword");
        expect(ids(open)).toContain("pause");
    });

    it("disables, with the reason, what needs a password Polaris does not keep", () => {
        const context = { ...CONTEXT, kept: false };
        for (const id of ["share", "password", "pause", "schedule"])
            expect(itemOf(network(), id, context)).toEqual({
                id,
                state: "disabled",
                reason: "noPassword"
            });
        expect(itemOf(network(), "edit", context)?.state).toBe("enabled");
        expect(itemOf(network(), "delete", context)?.state).toBe("enabled");
    });

    it("blocks changes while one is applying, and duplicates when the router is full", () => {
        const busy = { ...CONTEXT, busy: true };
        for (const id of ["pause", "schedule", "disconnect", "changePassword", "delete"])
            expect(itemOf(network(), id, busy)?.reason).toBe("busy");
        expect(itemOf(network(), "devices", busy)?.state).toBe("enabled");
        expect(itemOf(network(), "duplicate", { ...CONTEXT, full: true })?.reason).toBe("full");
    });

    it("will not delete the network Places made", () => {
        expect(itemOf(network({ homeAutomation: true }), "delete")?.reason).toBe("places");
    });
});

describe("switch", () => {
    it("is usable for a kept password and for an open network", () => {
        expect(switchState(network(), { kept: true, busy: false })).toEqual({
            disabled: false,
            reason: null
        });
        expect(
            switchState(network({}, { security: "open" }), { kept: false, busy: false }).disabled
        ).toBe(false);
    });

    it("is disabled with its reason otherwise", () => {
        expect(switchState(network(), { kept: false, busy: false })).toEqual({
            disabled: true,
            reason: "noPassword"
        });
        expect(switchState(network(), { kept: true, busy: true }).reason).toBe("busy");
    });
});

describe("plans a row comes to", () => {
    const plan = planOf(
        network(),
        network({ id: "guest", name: "Guest", vlan: 20 }, { ssid: "Guest" })
    );

    it("switches only the one network", () => {
        const next = withWifiEnabled(plan, "home", false);
        expect(next.networks[0]!.wifi!.enabled).toBe(false);
        expect(next.networks[1]).toBe(plan.networks[1]);
        expect(withWifiEnabled(plan, "home", true)).toBe(plan);
    });

    it("sets and clears hours and removes a network", () => {
        const timed = withWifiHours(plan, "guest", { ...HOURS, days: [...HOURS.days] });
        expect(timed.networks[1]!.wifi!.hours?.from).toBe("08:00");
        expect(withWifiHours(timed, "guest", null).networks[1]!.wifi!.hours).toBeNull();
        expect(withoutNetwork(plan, "home").networks.map((one) => one.id)).toEqual(["guest"]);
    });

    it("duplicates into a network of its own that asks for its own password", () => {
        const copy = duplicateNetwork(plan, plan.networks[0] as WifiNetwork);
        expect(copy.id).not.toBe("home");
        expect(copy.vlan).not.toBe(10);
        expect(copy.cidr).not.toBe(plan.networks[0]!.cidr);
        expect(copy.name).toBe("Home 2");
        expect(copy.wifi!.ssid).toBe("Home 2");
        expect(copy.accessPorts).toEqual([]);
        expect(copy.portal).toBeNull();
        expect(copy.reservations).toEqual([]);
        expect(networkSchema.safeParse(copy).success).toBe(true);
    });
});

describe("hours on the router", () => {
    const timed = network({}, { hours: { ...HOURS, days: [...HOURS.days] } });

    it("drops what the network forwards outside its hours, by the router's own clock", () => {
        const records = wifiHoursRecords(timed);
        expect(records.map((one) => one.key)).toEqual([
            "fw:home:hours:h0",
            "fw:home:hours:h1",
            "fw:home:hours:h2"
        ]);
        expect(records[0]).toEqual({
            menu: "/ip/firewall/filter",
            key: "fw:home:hours:h0",
            fields: {
                chain: "forward",
                "in-interface": "vlan10-home",
                time: "00:00:00-08:00:00,mon,tue,wed,thu,fri",
                action: "drop"
            }
        });
        expect(records[1]!.fields.time).toBe("22:00:00-23:59:59,mon,tue,wed,thu,fri");
        expect(records[2]!.fields.time).toBe("00:00:00-23:59:59,sat,sun");
        expect(closedWindows(HOURS).map((one) => one.time)).toEqual(
            records.map((one) => one.fields.time)
        );
    });

    it("writes only two windows when every day is open", () => {
        const every = network(
            {},
            {
                hours: {
                    days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
                    from: "06:00",
                    to: "23:00"
                }
            }
        );
        expect(wifiHoursRecords(every).map((one) => one.fields.time)).toEqual([
            "00:00:00-06:00:00",
            "23:00:00-23:59:59"
        ]);
    });

    it("writes nothing without hours, or for a network that is off", () => {
        expect(wifiHoursRecords(network())).toEqual([]);
        expect(
            wifiHoursRecords(
                network({}, { enabled: false, hours: { ...HOURS, days: [...HOURS.days] } })
            )
        ).toEqual([]);
    });

    it("is part of the plan's desired state, ahead of the isolation rules", () => {
        const state = desiredState(planOf(timed), {
            polarisAddress: null,
            hasLanList: true
        });
        const keys = state.owned.map((one) => one.key);
        expect(keys.filter((key) => key.startsWith("fw:home:hours:"))).toHaveLength(3);
        const gone = desiredState(planOf(network()), { polarisAddress: null, hasLanList: true });
        expect(gone.owned.some((one) => one.key.includes(":hours:"))).toBe(false);
    });

    it("keeps old plans readable: Wi-Fi saved before the switch is on, with no hours", () => {
        const legacy = JSON.parse(JSON.stringify(network()));
        delete legacy.wifi.enabled;
        delete legacy.wifi.hours;
        const parsed = networkSchema.parse(legacy);
        expect(parsed.wifi?.enabled).toBe(true);
        expect(parsed.wifi?.hours).toBeNull();
    });
});

describe("what the controller is told", () => {
    function controller() {
        const wlans: Record<string, unknown>[] = [];
        const fake = {
            wlans: async () => [],
            apGroups: async () => [],
            userGroups: async () => [],
            create: vi.fn(async (collection: string, body: Record<string, unknown>) => {
                if (collection === "wlanconf") wlans.push(body);
                return [{ _id: `${collection}-${wlans.length}` }];
            }),
            update: vi.fn(
                async (collection: string, _id: string, body: Record<string, unknown>) => {
                    if (collection === "wlanconf") wlans.push(body);
                    return [];
                }
            )
        };
        return { fake, wlans };
    }

    it("broadcasts a network that is on and does not a network that is off", async () => {
        const { fake, wlans } = controller();
        await applyToController(
            fake as unknown as UnifiController,
            planOf(
                network(),
                network({ id: "guest", name: "Guest", vlan: 20 }, { ssid: "Guest", enabled: false })
            ),
            { home: "correct horse", guest: "battery staple" },
            {}
        );
        expect(wlans.map((one) => [one.name, one.enabled])).toEqual([
            ["Home", true],
            ["Guest", false]
        ]);
    });
});

describe("delete confirmation", () => {
    it("names what stops working", () => {
        const heavy = network({
            vlan: 30,
            cidr: "10.30.0.0/24",
            polarisReach: true,
            accessPorts: ["ether3", "ether4"],
            reservations: [{ mac: "AA:BB:CC:DD:EE:01", address: "10.30.0.10" }],
            portal: { mode: "codes" } as unknown as RouterNetwork["portal"]
        });
        expect(deleteEffects(heavy)).toEqual([
            { kind: "wifi", ssid: "Home" },
            { kind: "network", vlan: 30, cidr: "10.30.0.0/24" },
            { kind: "dhcp" },
            { kind: "reservations", count: 1 },
            { kind: "portal" },
            { kind: "ports", count: 2 },
            { kind: "leg" }
        ]);
    });

    it("says only what a plain network has", () => {
        expect(deleteEffects(network({ dhcp: false })).map((one) => one.kind)).toEqual([
            "wifi",
            "network"
        ]);
    });
});

describe("optimistic change", () => {
    const before = planOf(network());
    const after = withWifiEnabled(before, "home", false);

    it("shows the change at once and takes the preview away once it is applied", async () => {
        const shown: (NetworkPlan | null)[] = [];
        const ok = await optimistically(
            (preview) => shown.push(preview),
            after,
            async () => true
        );
        expect(ok).toBe(true);
        expect(shown).toEqual([after, null]);
    });

    it("puts the row back when the router refuses", async () => {
        const shown: (NetworkPlan | null)[] = [];
        const ok = await optimistically(
            (preview) => shown.push(preview),
            after,
            async () => false
        );
        expect(ok).toBe(false);
        expect(shown).toEqual([after, null]);
    });

    it("puts the row back when the call throws", async () => {
        const shown: (NetworkPlan | null)[] = [];
        const ok = await optimistically(
            (preview) => shown.push(preview),
            after,
            async () => {
                throw new Error("offline");
            }
        );
        expect(ok).toBe(false);
        expect(shown.at(-1)).toBeNull();
    });

    it("keeps the row table's rows in step with the preview", () => {
        const rows = (plan: NetworkPlan) =>
            wifiRows(plan, "", NO_WIFI_FILTER).map((one) => one.wifi.enabled);
        expect(rows(before)).toEqual([true]);
        expect(rows(after)).toEqual([false]);
    });
});

import { describe, expect, it } from "vitest";
import { guessDevice } from "@/lib/router/equipment/clients/device-kind";
import { mergeClients } from "@/lib/router/equipment/clients/merge";
import { applyListings, type NamedLanDevice } from "@/lib/router/equipment/clients/app-devices";
import { whereaboutsOf } from "@/lib/router/equipment/clients/whereabouts";

const MAC = "CC:32:E5:42:72:D3";

function camera(known: Record<string, { name: string; firstSeen: string; lastSeen: string }> = {}) {
    return mergeClients({
        leases: [{ "mac-address": MAC, address: "10.77.0.110", "class-id": "udhcp 1.19.4" }],
        arp: [],
        hosts: [],
        stations: [],
        networks: [],
        known,
        now: Date.parse("2026-12-22T10:00:00Z")
    });
}

const listed: NamedLanDevice = {
    mac: MAC,
    name: "Garage",
    type: "camera",
    href: "/places/cameras?open=1",
    app: "Places"
};

describe("applyListings", () => {
    it("takes the type and name an app knows it by", () => {
        const [client] = applyListings(camera(), [listed]);
        expect(client).toMatchObject({
            name: "Garage",
            device: { kind: "camera", basis: "app" },
            listed: { app: "Places", type: "camera", href: "/places/cameras?open=1" }
        });
    });

    it("keeps a name given in the Router", () => {
        const known = { [MAC]: { name: "Driveway", firstSeen: "", lastSeen: "" } };
        expect(applyListings(camera(known), [listed])[0]!.name).toBe("Driveway");
    });

    it("leaves the guess where the machine is a hub of several things", () => {
        const [client] = applyListings(camera(), [{ ...listed, type: null }]);
        expect(client!.device.basis).toBe("class");
    });

    it("changes nothing for a machine no app knows", () => {
        const before = camera();
        expect(applyListings(before, [])[0]).toBe(before[0]);
    });
});

describe("TP-Link camera names", () => {
    const guess = (vendor: string | null, hostName: string) =>
        guessDevice({ vendor, hostName, classId: "udhcp 1.19.4" }).kind;

    it.each(["C200_4272D3", "C210_A1", "C310-77", "Tapo_C500_1"])(
        "reads %s as a camera",
        (name) => {
            expect(guess("TP-Link", name)).toBe("camera");
        }
    );

    it("needs the maker as well as the name", () => {
        expect(guess("Espressif", "C200_4272D3")).toBe("iot");
        expect(guess(null, "C200_4272D3")).toBe("iot");
    });
});

describe("whereaboutsOf", () => {
    it("finds by hardware address, or by IP only when no address was given", () => {
        const clients = mergeClients({
            leases: [{ "mac-address": MAC, address: "10.77.0.110" }],
            arp: [],
            hosts: [{ "mac-address": MAC, "on-interface": "ether3", vid: "10" }],
            stations: [],
            networks: [],
            known: {},
            now: Date.parse("2026-12-22T10:00:00Z")
        });
        expect(whereaboutsOf("r1", clients, { mac: MAC, ip: "" })).toMatchObject({
            port: "ether3",
            vlan: 10,
            href: `/router/clients?router=r1&client=${encodeURIComponent(MAC)}`
        });
        expect(whereaboutsOf("r1", clients, { mac: "", ip: "10.77.0.110" })).not.toBeNull();
        expect(
            whereaboutsOf("r1", clients, { mac: "AA:BB:CC:DD:EE:FF", ip: "10.77.0.110" })
        ).toBeNull();
    });
});

/** The maker of a device from its MAC prefix, and the addresses that have none. */

import { describe, expect, it } from "vitest";
import data from "@/lib/router/equipment/clients/oui-data.json";
import { isPrivateMac, OUI_SOURCE, vendorOf } from "@/lib/router/equipment/clients/vendor";

describe("vendorOf", () => {
    it("reads a prefix in any notation", () => {
        expect(vendorOf("B8:27:EB:00:00:01")).toBe("Raspberry Pi");
        expect(vendorOf("b8-27-eb-00-00-01")).toBe("Raspberry Pi");
        expect(vendorOf("b827eb000001")).toBe("Raspberry Pi");
    });

    it("says nothing for a prefix it does not hold", () => {
        expect(vendorOf("FC:FC:FC:00:00:01")).toBeNull();
    });

    it("holds the whole registry, brand names included", () => {
        expect(vendorOf("00:00:5E:00:53:01")).toMatch(/IANA/);
        expect(data.l.length).toBeGreaterThan(10_000);
        expect(OUI_SOURCE.retrieved).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it("tells makers sharing one 24-bit block apart by the finer registries", () => {
        // A block whose first byte has the locally administered bit set is never looked up.
        const listed = (rows: readonly (readonly [string, string])[]) => {
            for (const [name, prefixes] of rows) {
                const prefix = prefixes
                    .split(" ")
                    .find((one) => (Number.parseInt(one.slice(0, 2), 16) & 2) === 0);
                if (prefix) return { name, mac: prefix.padEnd(12, "0") };
            }
            throw new Error("no listed block");
        };
        const medium = listed(data.m as [string, string][]);
        const small = listed(data.s as [string, string][]);
        expect(vendorOf(medium.mac)).toBe(medium.name);
        expect(vendorOf(small.mac)).toBe(small.name);
    });

    it("says nothing for something that is not a MAC", () => {
        expect(vendorOf("")).toBeNull();
        expect(vendorOf("B8:27:EB")).toBeNull();
    });

    it("does not look up a made-up address", () => {
        // The second bit of the first byte set: locally administered, as a phone's privacy MAC.
        expect(isPrivateMac("BA:27:EB:00:00:01")).toBe(true);
        expect(vendorOf("BA:27:EB:00:00:01")).toBeNull();
        expect(isPrivateMac("B8:27:EB:00:00:01")).toBe(false);
    });
});

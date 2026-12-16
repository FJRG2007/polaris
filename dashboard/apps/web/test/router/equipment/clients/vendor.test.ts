/** The maker of a device from its MAC prefix, and the addresses that have none. */

import { describe, expect, it } from "vitest";
import { isPrivateMac, vendorOf } from "@/lib/router/equipment/clients/vendor";

describe("vendorOf", () => {
    it("reads a prefix in any notation", () => {
        expect(vendorOf("B8:27:EB:00:00:01")).toBe("Raspberry Pi");
        expect(vendorOf("b8-27-eb-00-00-01")).toBe("Raspberry Pi");
        expect(vendorOf("b827eb000001")).toBe("Raspberry Pi");
    });

    it("says nothing for a prefix it does not hold", () => {
        expect(vendorOf("00:00:5E:00:53:01")).toBeNull();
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

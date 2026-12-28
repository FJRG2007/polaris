import { afterEach, describe, expect, it } from "vitest";
import * as lan from "../../src/lib/tv/lan-addresses";

afterEach(() => lan.forgetLanAddresses());

describe("readLanAddresses", () => {
    it("keeps private IPv4 only, deduplicated and capped", () => {
        expect(
            lan.readLanAddresses(
                "192.168.1.20, 10.0.0.5,8.8.8.8,127.0.0.1,169.254.3.4,fe80::1,nonsense,192.168.1.20,172.16.0.2,100.64.0.9,10.1.1.1"
            )
        ).toEqual(["192.168.1.20", "10.0.0.5", "172.16.0.2", "100.64.0.9"]);
    });

    it("reads nothing from a missing value", () => {
        expect(lan.readLanAddresses(null)).toEqual([]);
        expect(lan.readLanAddresses("")).toEqual([]);
    });
});

describe("lanAddressesOf", () => {
    it("answers what the TV last said, and forgets a silent TV after a day", () => {
        lan.noteLanAddresses("key-1", ["192.168.1.20"], 0);
        expect(lan.lanAddressesOf("key-1", 1_000)).toEqual(["192.168.1.20"]);
        lan.noteLanAddresses("key-1", [], 2_000);
        expect(lan.lanAddressesOf("key-1", 3_000)).toEqual(["192.168.1.20"]);
        expect(lan.lanAddressesOf("key-1", 25 * 60 * 60_000)).toEqual([]);
    });
});

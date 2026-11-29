/**
 * The venue server's LAN addresses: private IPv4 and `.local` over https only,
 * IPs first, public names and plain http left out.
 */

import { describe, expect, it } from "vitest";
import { internetOrigin, isLanOrigin, lanOrigins, linkAddress } from "@polaris-app/hospitality/src/model/lan-address";

describe("hospitality LAN address", () => {
    it("keeps private and .local https origins, IPs first", () => {
        expect(lanOrigins(["https://pos.example.com", "https://polaris.local/", "https://192.168.1.20", "http://10.0.0.2", "https://8.8.8.8", 3, "https://172.20.1.1"])).toEqual(["https://192.168.1.20", "https://172.20.1.1", "https://polaris.local"]);
    });

    it("refuses what is not a LAN origin", () => {
        expect(isLanOrigin("https://172.32.0.1")).toBe(false);
        expect(isLanOrigin("not a url")).toBe(false);
        expect(linkAddress("https://192.168.1.20")).toBe("https://192.168.1.20/hospitality-link");
    });

    it("puts the LAN name under the domain last: it needs public DNS", () => {
        expect(lanOrigins(["https://lan-192-168-1-5.example.com", "https://polaris.local", "https://192.168.1.5"])).toEqual(["https://192.168.1.5", "https://polaris.local", "https://lan-192-168-1-5.example.com"]);
    });

    it("names the internet address with the Polaris domain, whatever address the page is on (BUG-0105)", () => {
        const addresses = ["https://polaris.example.com", "https://lan-192-168-1-5.example.com", "https://192.168.1.5", "https://polaris.local"];
        expect(internetOrigin(addresses, "https://192.168.1.5")).toBe("https://polaris.example.com");
        expect(internetOrigin(addresses, "https://polaris.example.com")).toBe("https://polaris.example.com");
        // An instance that lists nothing: the page's own public origin, never a LAN one.
        expect(internetOrigin([], "https://pos.example.org")).toBe("https://pos.example.org");
        expect(internetOrigin([], "https://192.168.1.5")).toBeNull();
    });
});

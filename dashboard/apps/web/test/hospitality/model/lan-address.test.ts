/**
 * The venue server's LAN addresses: private IPv4 and `.local` over https only,
 * IPs first, public names and plain http left out.
 */

import { describe, expect, it } from "vitest";
import { isLanOrigin, lanOrigins, linkAddress } from "@polaris-app/hospitality/src/model/lan-address";

describe("hospitality LAN address", () => {
    it("keeps private and .local https origins, IPs first", () => {
        expect(lanOrigins(["https://pos.example.com", "https://polaris.local/", "https://192.168.1.20", "http://10.0.0.2", "https://8.8.8.8", 3, "https://172.20.1.1"])).toEqual(["https://192.168.1.20", "https://172.20.1.1", "https://polaris.local"]);
    });

    it("refuses what is not a LAN origin", () => {
        expect(isLanOrigin("https://172.32.0.1")).toBe(false);
        expect(isLanOrigin("not a url")).toBe(false);
        expect(linkAddress("https://192.168.1.20")).toBe("https://192.168.1.20/hospitality-link");
    });
});

import { describe, expect, it } from "vitest";
import { noLookups, notReached, routerOnly } from "@/lib/dns-blocker/not-reached";

const unfiltered = { search: "", outcome: "all", client: "", type: "" } as const;
const read = (queries: number, logOff = false) => ({ stats: { queries }, logOff });

describe("a filter nobody asks", () => {
    it("says so only for an unfiltered, recorded, empty log", () => {
        expect(noLookups(unfiltered, read(0))).toBe(true);
        expect(noLookups(unfiltered, read(1))).toBe(false);
        expect(noLookups(unfiltered, read(0, true))).toBe(false);
        expect(noLookups({ ...unfiltered, client: "192.168.88.20" }, read(0))).toBe(false);
        expect(noLookups({ ...unfiltered, search: "example" }, read(0))).toBe(false);
        expect(noLookups({ ...unfiltered, outcome: "blocked" }, read(0))).toBe(false);
    });

    it("offers to force the routers that can, and stays quiet once one does", () => {
        const routers = [
            { id: "new", supported: true },
            { id: "old", supported: false }
        ];
        expect(notReached({ forced: false, routers, unread: false })).toEqual({
            kind: "router",
            routerIds: ["new"]
        });
        expect(notReached({ forced: true, routers, unread: false })).toBeNull();
        expect(notReached({ forced: false, routers: [routers[1]!], unread: false })).toEqual({
            kind: "router",
            routerIds: []
        });
    });

    it("names the address without a managed router, but not for one that did not answer", () => {
        expect(notReached({ forced: false, routers: [], unread: false })).toEqual({
            kind: "address"
        });
        expect(notReached({ forced: false, routers: [], unread: true })).toBeNull();
    });
});

describe("routerOnly", () => {
    const network = {
        routerId: "r1",
        id: "a",
        name: "Office",
        cidr: "192.0.2.0/24",
        gateway: "192.0.2.1",
        filtered: false,
        legged: false,
        handedOut: false,
        supported: true
    };

    it("says so when the only source is a router, with what sets it up", () => {
        expect(routerOnly([{ address: "192.0.2.1" }], [network])).toEqual({
            address: "192.0.2.1",
            routerIds: ["r1"]
        });
    });

    it("is quiet once devices show under their own address", () => {
        expect(routerOnly([{ address: "192.0.2.20" }], [network])).toBeNull();
        expect(
            routerOnly([{ address: "192.0.2.1" }, { address: "192.0.2.20" }], [network])
        ).toBeNull();
    });
});

import { describe, expect, it } from "vitest";
import { noLookups, notReached } from "@/lib/dns-blocker/not-reached";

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

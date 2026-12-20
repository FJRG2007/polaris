/**
 * Sites: the first read puts every router there already is on a "Home" site
 * and moves nothing; later reads place a router no site holds on the first
 * site; a gateway is known by its MAC, or by its address as one server saw it.
 */

import { describe, expect, it } from "vitest";
import {
    MAX_MEMBERS,
    addSite,
    migrateSites,
    moveRouter,
    noteGateway,
    readSites,
    removeSite,
    renameSite,
    siteOf,
    SiteRefusal,
    siteNameKey,
    siteNameSchema,
    type SitesState
} from "@/lib/router/sites";

const HOME = "0190f1c2-0000-7000-8000-0000000000a1";
const OFFICE = "0190f1c2-0000-7000-8000-0000000000a2";
const HOST = "host:0190f1c2-0000-7000-8000-0000000000b1";
const ROS = "equipment:0190f1c2-0000-7000-8000-0000000000c1";
const UNIFI = "equipment:0190f1c2-0000-7000-8000-0000000000c2";
const NOW = "2026-06-01T10:00:00.000Z";
const IDS = { siteId: HOME, now: NOW, homeName: "Home" };

function twoSites(): SitesState {
    return {
        version: 1,
        sites: [
            { id: HOME, name: "Home", createdAt: NOW },
            { id: OFFICE, name: "Office", createdAt: NOW }
        ],
        members: { [HOST]: HOME, [ROS]: OFFICE },
        gateways: []
    };
}

describe("migrateSites", () => {
    it("puts every existing router on one Home site the first time", () => {
        const { state, changed } = migrateSites(readSites(null), [HOST, ROS], IDS);
        expect(changed).toBe(true);
        expect(state.sites).toEqual([{ id: HOME, name: "Home", createdAt: NOW }]);
        expect(state.members).toEqual({ [HOST]: HOME, [ROS]: HOME });
    });

    it("writes nothing once every router has a site", () => {
        const first = migrateSites(readSites(null), [HOST, ROS], IDS).state;
        const again = migrateSites(readSites(JSON.stringify(first)), [HOST, ROS], IDS);
        expect(again.changed).toBe(false);
        expect(again.state).toEqual(first);
    });

    it("places a router added since on the first site, and keeps others where they are", () => {
        const { state, changed } = migrateSites(
            readSites(JSON.stringify(twoSites())),
            [HOST, ROS, UNIFI],
            IDS
        );
        expect(changed).toBe(true);
        expect(state.members).toEqual({ [HOST]: HOME, [ROS]: OFFICE, [UNIFI]: HOME });
    });

    it("keeps the site of a router that is gone, so a restored one returns to it", () => {
        const { state } = migrateSites(readSites(JSON.stringify(twoSites())), [HOST], IDS);
        expect(state.members[ROS]).toBe(OFFICE);
    });

    it("moves a router whose site no longer exists to the first site", () => {
        const stored = { ...twoSites(), sites: [twoSites().sites[0]!] };
        const { state, changed } = migrateSites(
            readSites(JSON.stringify(stored)),
            [HOST, ROS],
            IDS
        );
        expect(changed).toBe(true);
        expect(state.members[ROS]).toBe(HOME);
    });

    it("starts fresh from an unreadable value, which the caller keeps aside", () => {
        const reading = readSites("{not json");
        expect(reading).toEqual({ kind: "unreadable", raw: "{not json" });
        const { state, changed } = migrateSites(reading, [HOST], IDS);
        expect(changed).toBe(true);
        expect(state.members).toEqual({ [HOST]: HOME });
    });

    it("drops a gone gateway's membership with the gateway", () => {
        const gone = "gateway:aa:bb:cc:00:11:22";
        const kept = "gateway:aa:bb:cc:00:11:33";
        const stored: SitesState = {
            ...twoSites(),
            members: { ...twoSites().members, [gone]: OFFICE, [kept]: OFFICE },
            gateways: [
                {
                    key: "aa:bb:cc:00:11:33",
                    address: "192.168.1.1",
                    mac: "aa:bb:cc:00:11:33",
                    seenBy: ["server-1"],
                    firstSeen: NOW,
                    lastSeen: NOW
                }
            ]
        };
        const { state, changed } = migrateSites(readSites(JSON.stringify(stored)), [HOST], IDS);
        expect(changed).toBe(true);
        expect(state.members[gone]).toBeUndefined();
        expect(state.members[kept]).toBe(OFFICE);
    });

    it("when full, drops only routers gone everywhere, never another administrator's", () => {
        const members: Record<string, string> = {};
        for (let at = 0; at < MAX_MEMBERS; at++)
            members[`host:0190f1c2-0000-7000-8000-${at.toString(16).padStart(12, "0")}`] = OFFICE;
        const refs = Object.keys(members);
        const mine = refs[0]!;
        const theirs = refs[1]!;
        const stored: SitesState = { ...twoSites(), members };
        const { state } = migrateSites(readSites(JSON.stringify(stored)), [mine], IDS, [theirs]);
        expect(state.members).toEqual({ [mine]: OFFICE, [theirs]: OFFICE });
    });

    it("ignores a reference that is not a router's", () => {
        const { state } = migrateSites(readSites(null), [HOST, "host:../../etc"], IDS);
        expect(Object.keys(state.members)).toEqual([HOST]);
    });
});

describe("site changes", () => {
    it("adds, renames and refuses a name already taken in any case", () => {
        const added = addSite(twoSites(), {
            id: "0190f1c2-0000-7000-8000-0000000000a3",
            name: "Cabin",
            createdAt: NOW
        });
        expect(added.sites.map(({ name }) => name)).toEqual(["Home", "Office", "Cabin"]);
        expect(() =>
            addSite(added, {
                id: "0190f1c2-0000-7000-8000-0000000000a4",
                name: "office",
                createdAt: NOW
            })
        ).toThrow(SiteRefusal);
        expect(renameSite(added, OFFICE, "Shop").sites[1]?.name).toBe("Shop");
        expect(() => renameSite(added, OFFICE, "CABIN")).toThrow(SiteRefusal);
    });

    it("moves a removed site's routers to the one picked, and never removes the last", () => {
        const state = removeSite(twoSites(), OFFICE, HOME);
        expect(state.sites.map(({ id }) => id)).toEqual([HOME]);
        expect(state.members[ROS]).toBe(HOME);
        expect(() => removeSite(state, HOME, HOME)).toThrow(SiteRefusal);
    });

    it("moves one router, and refuses a site that does not exist", () => {
        expect(siteOf(moveRouter(twoSites(), HOST, OFFICE), HOST)).toBe(OFFICE);
        expect(() => moveRouter(twoSites(), HOST, "0190f1c2-0000-7000-8000-0000000000ff")).toThrow(
            SiteRefusal
        );
    });

    it("refuses a router new to a full member map", () => {
        const members: Record<string, string> = {};
        for (let at = 0; at < MAX_MEMBERS; at++)
            members[`host:0190f1c2-0000-7000-8000-${at.toString(16).padStart(12, "0")}`] = HOME;
        const full: SitesState = { ...twoSites(), members };
        const fresh = "equipment:0190f1c2-0000-7000-8000-0000000000ff";
        expect(() => moveRouter(full, fresh, OFFICE)).toThrow(
            expect.objectContaining({ code: "routerLimit" })
        );
        expect(
            siteOf(moveRouter(full, Object.keys(members)[0]!, OFFICE), Object.keys(members)[0]!)
        ).toBe(OFFICE);
    });

    it("normalizes a name before checking it", () => {
        expect(siteNameSchema.parse("  Main   office ")).toBe("Main office");
        expect(siteNameSchema.safeParse("   ").success).toBe(false);
        expect(siteNameSchema.safeParse("a\u0007b").success).toBe(false);
    });

    it("compares names by one key on both sides: case, accents and spacing do not count", () => {
        expect(siteNameKey("  Casa   Málaga ")).toBe(siteNameKey("casa malaga"));
        expect(siteNameKey("Office")).not.toBe(siteNameKey("Offices"));
        const accented = addSite(twoSites(), {
            id: "0190f1c2-0000-7000-8000-0000000000a3",
            name: "Málaga",
            createdAt: NOW
        });
        expect(() => renameSite(accented, OFFICE, "MALAGA")).toThrow(
            expect.objectContaining({ code: "duplicate" })
        );
        expect(renameSite(accented, OFFICE, "office").sites[1]?.name).toBe("office");
    });
});

describe("noteGateway", () => {
    const state = twoSites();
    const seen = { address: "192.168.1.1", mac: "aa:bb:cc:00:11:22", by: "server-1", now: NOW };

    it("registers a router behind many servers once, by its MAC", () => {
        const first = noteGateway(state, seen)!;
        const second = noteGateway(first, { ...seen, by: "server-2" })!;
        expect(second.gateways).toHaveLength(1);
        expect(second.gateways[0]).toMatchObject({
            key: seen.mac,
            seenBy: ["server-2", "server-1"]
        });
    });

    it("keeps the same address in two houses apart when no MAC was seen", () => {
        const one = noteGateway(state, { ...seen, mac: null })!;
        const two = noteGateway(one, { ...seen, mac: null, by: "server-2" })!;
        expect(two.gateways.map(({ key }) => key)).toEqual([
            "192.168.1.1@server-1",
            "192.168.1.1@server-2"
        ]);
    });

    it("writes nothing for a report repeated within the refresh window", () => {
        const first = noteGateway(state, seen)!;
        expect(noteGateway(first, { ...seen, now: "2026-06-01T10:05:00.000Z" })).toBeNull();
        expect(noteGateway(first, { ...seen, now: "2026-06-01T10:30:00.000Z" })).not.toBeNull();
    });

    it("ignores a public next hop, which is a data centre's", () => {
        expect(noteGateway(state, { ...seen, address: "11.0.0.1" })).toBeNull();
    });
});

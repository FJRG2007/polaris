/** Which services may run on several servers, and where their addresses lead. */

import { describe, expect, it } from "vitest";
import * as plan from "@/lib/service-servers/plan";

const app = {
    sourceType: "git",
    targetId: "home",
    target: { runtime: "compose" },
    volumes: [],
    keepReleases: false,
    sleepAfterMinutes: null,
    environment: { networkMode: "shared" },
    other: { id: "other", runtime: "compose" }
};

describe("a service that may run on several servers", () => {
    it("is one with nothing that belongs to a single server", () => {
        expect(plan.spreadRefusal(app)).toBeNull();
        expect(plan.spreadRefusal({ ...app, volumes: [{}] })).toBe("files");
        expect(plan.spreadRefusal({ ...app, sourceType: "compose" })).toBe("compose-file");
        expect(plan.spreadRefusal({ ...app, keepReleases: true })).toBe("releases");
        expect(plan.spreadRefusal({ ...app, sleepAfterMinutes: 30 })).toBe("sleeps");
        expect(plan.spreadRefusal({ ...app, environment: { networkMode: "limited" } })).toBe(
            "limited"
        );
        expect(plan.spreadRefusal({ ...app, other: { id: "home", runtime: "compose" } })).toBe(
            "same-server"
        );
        expect(plan.spreadRefusal({ ...app, other: { id: "x", runtime: "swarm" } })).toBe("swarm");
    });
});

describe("an answer", () => {
    it("is the service's own, errors included, and never the edge's in its place", () => {
        expect(plan.answersFor({ code: 200 })).toBe(true);
        expect(plan.answersFor({ code: 401 })).toBe(true);
        expect(plan.answersFor({ code: 500 })).toBe(true);
        expect(plan.answersFor({ code: 502 })).toBe(false);
        expect(plan.answersFor({ code: 504 })).toBe(false);
        expect(plan.answersFor({ code: 404, notRouted: true })).toBe(false);
        expect(plan.answersFor({ code: null })).toBe(false);
    });
});

describe("a certificate that is not there yet", () => {
    it("is told from a server that does not answer", () => {
        const self = { code: null, errorCode: "DEPTH_ZERO_SELF_SIGNED_CERT" };
        expect(plan.onlyCertificate(self)).toBe(true);
        expect(plan.onlyCertificate({ code: null, errorCode: "ERR_TLS_CERT_ALTNAME_INVALID" })).toBe(
            true
        );
        expect(plan.onlyCertificate({ code: null, errorCode: "ECONNREFUSED" })).toBe(false);
        expect(plan.onlyCertificate({ code: null })).toBe(false);
        expect(plan.onlyCertificate({ code: 502 })).toBe(false);
    });
});

describe("where an address leads", () => {
    const home = { ip: "203.0.113.1", healthy: true, proven: null };
    const other = { ip: "203.0.113.2", healthy: true, proven: ["shop.test"] };

    it("is every server that answers it with its certificate", () => {
        expect(plan.ledTo("shop.test", [home, other])).toEqual(["203.0.113.1", "203.0.113.2"]);
        expect(plan.ledTo("new.test", [home, other])).toEqual(["203.0.113.1"]);
        expect(plan.ledTo("shop.test", [{ ...home, healthy: false }, other])).toEqual([
            "203.0.113.2"
        ]);
    });

    it("stays as it is when no server answers", () => {
        const silent = [
            { ...home, healthy: false },
            { ...other, healthy: false }
        ];
        expect(plan.ledTo("shop.test", silent)).toBeNull();
    });
});

describe("the records of a name", () => {
    const record = (id: string, content: string, proxied = false) => ({ id, content, proxied });
    const ours = ["203.0.113.1", "203.0.113.2", "203.0.113.3"];

    it("gain the servers that are missing and lose the ones that stopped", () => {
        expect(
            plan.recordChanges(
                [record("a", "203.0.113.1"), record("b", "203.0.113.3")],
                ["203.0.113.1", "203.0.113.2"],
                ours
            )
        ).toEqual({ add: ["203.0.113.2"], remove: ["b"], proxied: false });
    });

    it("keep one of two that say the same", () => {
        expect(
            plan.recordChanges(
                [record("a", "203.0.113.1"), record("b", "203.0.113.1")],
                ["203.0.113.1"],
                ours
            )
        ).toMatchObject({ add: [], remove: ["b"] });
    });

    it("are left alone when they lead somewhere else, or are not there", () => {
        expect(plan.recordChanges([record("a", "198.51.100.9")], ours, ours)).toBeNull();
        expect(plan.recordChanges([], ours, ours)).toBeNull();
    });

    it("keep what somebody else added beside them", () => {
        const changes = plan.recordChanges(
            [record("a", "203.0.113.1", true), record("x", "198.51.100.9", true)],
            ["203.0.113.1"],
            ours
        );
        expect(changes).toEqual({ add: [], remove: [], proxied: true });
    });
});

describe("what is written down", () => {
    it("is read back, and starts empty when it cannot be", () => {
        const empty = plan.readSpread(null);
        expect(empty).toMatchObject({ misses: 0, ours: [], names: [], missedSince: null });
        expect(plan.readSpread("not json")).toEqual(empty);
        expect(plan.readSpread(JSON.stringify({ ...empty, misses: 3 })).misses).toBe(3);
        expect(plan.readProven("[1]")).toEqual([]);
        expect(plan.askedAs("*.shop.test")).toBe("polaris-check.shop.test");
        expect(plan.wildcardsOver("a.b.shop.test")).toEqual(["*.b.shop.test", "*.shop.test"]);
        expect(plan.wildcardsOver("*.shop.test")).toEqual([]);
    });
});

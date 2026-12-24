/**
 * Choosing a camera's route: the scoring, the choice, the hysteresis that
 * stops two similar routes trading places, and how a camera saved before routes
 * existed reads - it stays on the one way in it was configured with.
 */

import { describe, expect, it } from "vitest";
import * as plan from "@polaris-app/places/src/lib/camera-routes";
import { relayServerFor } from "@polaris-app/places/src/lib/relay";

const NOW = 10_000_000;

function healthy(
    latencyMs: number,
    count = 3,
    extra: Partial<plan.RouteSample> = {}
): plan.RouteHealth {
    let health: plan.RouteHealth | undefined;
    for (let index = 0; index < count; index += 1)
        health = plan.recordSample(health, {
            at: NOW - (count - index) * 1000,
            ok: true,
            latencyMs,
            ...extra
        });
    return health!;
}

function failing(count = plan.DOWN_AFTER): plan.RouteHealth {
    let health: plan.RouteHealth | undefined;
    for (let index = 0; index < count; index += 1)
        health = plan.recordSample(health, { at: NOW, ok: false, latencyMs: null });
    return health!;
}

const camera = { reachVia: "direct", vendor: "hikvision" };
const routes = plan.candidateRoutes(camera, ["local", "srv-a", "srv-b"]);

describe("candidate routes", () => {
    it("lists direct first for a direct camera, then every relay server once", () => {
        expect(routes.map((route) => route.id)).toEqual(["direct", "server:srv-a", "server:srv-b"]);
        expect(routes.find((route) => route.preferred)?.id).toBe("direct");
        expect(routes.map((route) => route.relayServer)).toEqual(["local", "srv-a", "srv-b"]);
    });

    it("keeps a Matter camera on the one route it was paired on", () => {
        const pinned = plan.candidateRoutes(
            { reachVia: "server:srv-a", vendor: "matter" },
            ["local", "srv-b"],
            {
                pinned: true
            }
        );
        expect(pinned.map((route) => route.id)).toEqual(["server:srv-a"]);
    });

    it("lists the Tapo cloud as unavailable, with why, and never scores it", () => {
        const tapo = plan.candidateRoutes({ reachVia: "direct", vendor: "tapo-cloud" }, []);
        const cloud = tapo.find((route) => route.kind === "cloud");
        expect(cloud).toMatchObject({
            id: "cloud:tapo",
            unavailable: "noPermittedApi",
            relayServer: null
        });
        expect(plan.scoreRoute(cloud!, healthy(5))).toBeNull();
        expect(plan.routeState(cloud!, undefined, "direct")).toBe("unavailable");
    });
});

describe("existing camera configs", () => {
    it("maps every legacy reachVia to the route it already used", () => {
        expect(plan.preferredRoute("direct")).toBe("direct");
        expect(plan.preferredRoute("local")).toBe("direct");
        expect(plan.preferredRoute("")).toBe("direct");
        expect(plan.preferredRoute(null)).toBe("direct");
        expect(plan.preferredRoute("server:")).toBe("direct");
        expect(plan.preferredRoute("server:host-1")).toBe("server:host-1");
        expect(plan.preferredRoute("  server:host-1  ")).toBe("server:host-1");
    });

    it("reads an unmoved camera exactly as before, and a moved one on its active route", () => {
        expect(relayServerFor("direct")).toBe("local");
        expect(relayServerFor("server:host-1")).toBe("host-1");
        expect(relayServerFor("server:host-1", null)).toBe("host-1");
        expect(relayServerFor("server:host-1", "direct")).toBe("local");
        expect(relayServerFor("direct", "server:host-2")).toBe("host-2");
        // A value the route manager never writes is ignored, not followed.
        expect(relayServerFor("server:host-1", "cloud:tapo")).toBe("host-1");
    });

    it("starts an old server camera on its server, with direct as the fallback", () => {
        const old = plan.candidateRoutes({ reachVia: "server:host-1", vendor: "generic" }, [
            "local"
        ]);
        expect(old.map((route) => [route.id, route.preferred])).toEqual([
            ["server:host-1", true],
            ["direct", false]
        ]);
        const choice = plan.selectRoute(old, new Map(), { id: "server:host-1", since: 0 }, NOW);
        expect(choice).toEqual({ id: "server:host-1", switched: false, reason: "kept" });
    });
});

describe("scoring", () => {
    it("prefers a near route to a far one and a measured one to a guess", () => {
        const [direct, server] = routes;
        const near = plan.scoreRoute(direct!, healthy(5))!;
        const far = plan.scoreRoute(server!, healthy(300))!;
        const unknown = plan.scoreRoute(server!, undefined)!;
        expect(near).toBeGreaterThan(far);
        expect(near).toBeGreaterThan(unknown);
    });

    it("charges dropped frames and earns a little for bitrate", () => {
        const [, server] = routes;
        const clean = plan.scoreRoute(server!, healthy(20, 3, { droppedRatio: 0 }))!;
        const dropping = plan.scoreRoute(server!, healthy(20, 3, { droppedRatio: 0.3 }))!;
        const carrying = plan.scoreRoute(server!, healthy(20, 3, { bitrateKbps: 4000 }))!;
        expect(dropping).toBeLessThan(clean);
        expect(carrying).toBeGreaterThan(clean);
    });

    it("takes a route down after repeated failures and back up on its first success", () => {
        const [direct] = routes;
        expect(plan.scoreRoute(direct!, failing(1))).not.toBeNull();
        const down = failing();
        expect(plan.scoreRoute(direct!, down)).toBeNull();
        const back = plan.recordSample(down, { at: NOW, ok: true, latencyMs: 10 });
        expect(back.failures).toBe(0);
        expect(plan.scoreRoute(direct!, back)).not.toBeNull();
    });

    it("keeps only the newest samples", () => {
        expect(healthy(10, 20).samples).toHaveLength(plan.MAX_SAMPLES);
    });

    it("reports quality from successful samples only", () => {
        let health = healthy(10, 2, { width: 1920, height: 1080, bitrateKbps: 2500 });
        health = plan.recordSample(health, { at: NOW, ok: false, latencyMs: null });
        expect(plan.routeQuality(health)).toMatchObject({
            latencyMs: 10,
            height: 1080,
            bitrateKbps: 2500
        });
    });
});

describe("selection", () => {
    it("picks the best route when nothing is active yet", () => {
        const health = new Map([["server:srv-a", healthy(10)]]);
        expect(plan.selectRoute(routes, health, null, NOW)).toEqual({
            id: "server:srv-a",
            switched: true,
            reason: "initial"
        });
    });

    it("leaves a failed route at once, even inside the dwell time", () => {
        const health = new Map([
            ["direct", failing()],
            ["server:srv-a", healthy(80)]
        ]);
        const choice = plan.selectRoute(routes, health, { id: "direct", since: NOW - 1000 }, NOW);
        expect(choice).toEqual({ id: "server:srv-a", switched: true, reason: "failed" });
    });

    it("stays on a failed route when there is nowhere else to go", () => {
        const health = new Map(routes.map((route) => [route.id, failing()]));
        const choice = plan.selectRoute(routes, health, { id: "direct", since: 0 }, NOW);
        expect(choice).toEqual({ id: "direct", switched: false, reason: "none" });
    });

    it("does not flap between two routes of similar quality", () => {
        const health = new Map([
            ["direct", healthy(100)],
            ["server:srv-a", healthy(10)]
        ]);
        // The server scores a little higher, not enough to leave the active one.
        expect(plan.scoreRoute(routes[1]!, health.get("server:srv-a"))!).toBeGreaterThan(
            plan.scoreRoute(routes[0]!, health.get("direct"))!
        );
        const choice = plan.selectRoute(routes, health, { id: "direct", since: 0 }, NOW);
        expect(choice.switched).toBe(false);
    });

    it("switches back to a clearly better route once it is steady and the dwell has passed", () => {
        const health = new Map([
            ["server:srv-a", healthy(350)],
            ["direct", healthy(5)]
        ]);
        const settled = { id: "server:srv-a", since: NOW - plan.MIN_DWELL_MS };
        expect(plan.selectRoute(routes, health, settled, NOW)).toEqual({
            id: "direct",
            switched: true,
            reason: "better"
        });
        const fresh = { id: "server:srv-a", since: NOW - 1000 };
        expect(plan.selectRoute(routes, health, fresh, NOW).switched).toBe(false);
        // One good answer is not steady yet.
        const once = new Map(health);
        once.set("direct", plan.recordSample(failing(1), { at: NOW, ok: true, latencyMs: 5 }));
        expect(plan.selectRoute(routes, once, settled, NOW).switched).toBe(false);
    });

    it("moves off a route that is no longer a candidate", () => {
        const health = new Map([["direct", healthy(5)]]);
        const gone = { id: "server:removed", since: 0 };
        expect(plan.selectRoute(routes, health, gone, NOW)).toMatchObject({
            id: "direct",
            switched: true
        });
    });

    it("ranks usable routes best first and leaves out the down ones", () => {
        const health = new Map([
            ["direct", failing()],
            ["server:srv-a", healthy(200)],
            ["server:srv-b", healthy(20)]
        ]);
        expect(plan.rankedRoutes(routes, health).map((route) => route.id)).toEqual([
            "server:srv-b",
            "server:srv-a"
        ]);
    });
});

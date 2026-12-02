/**
 * The pieces under the optimistic power controls (BUG-0243): what a row says while
 * a start, stop or redeploy is on its way, what the power route accepts, and how
 * the screens read its answer.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type {
    GameServerFacts,
    GameServerLive
} from "@polaris-app/game-servers/src/lib/games-service";
import {
    STATUS_BADGE,
    STATUS_ORDER,
    filterServers,
    rowPower,
    statusOf,
    withPower,
    type ServerView
} from "@polaris-app/game-servers/src/screens/list";
import { requestPower } from "@polaris-app/game-servers/src/components/power-request";

// The verbs themselves reach containers; only the request's shape is under test.
vi.mock("@polaris-app/game-servers/src/lib/games-flush", () => ({ flushGameWorld: vi.fn() }));
vi.mock("@polaris-app/game-servers/src/lib/duplicate-busy", () => ({ refuseWhileCopying: vi.fn() }));
vi.mock("@polaris-app/game-servers/src/lib/games-operations", () => ({
    restartServerNow: vi.fn(),
    setServerRunning: vi.fn()
}));
const { powerRequestSchema } = await import("@polaris-app/game-servers/src/lib/games-power");

function facts(over: Partial<GameServerFacts> = {}): GameServerFacts {
    return {
        id: "s",
        name: "Server",
        catalogId: "minecraft",
        catalogName: "Minecraft",
        game: "minecraft",
        applicationId: "app",
        serverName: "node-0",
        running: true,
        address: "survival.mc.example.com",
        slots: 20,
        release: "1.21.4",
        software: "Paper",
        edition: "java",
        crossplay: false,
        lastOnlineAt: null,
        onlineSince: null,
        message: null,
        ...over
    };
}

const LIVE_UP: GameServerLive = {
    id: "s",
    answering: true,
    containerRunning: true,
    online: 3,
    max: 20,
    players: [],
    message: null,
    crashLoop: null
};

function row(over: Partial<ServerView> = {}): ServerView {
    return {
        id: "s",
        name: "Server",
        catalogId: "minecraft",
        catalogName: "Minecraft",
        game: "minecraft",
        applicationId: "app",
        status: "running",
        canManage: true,
        canRemove: true,
        favorite: false,
        archived: false,
        facts: facts(),
        live: LIVE_UP,
        ...over
    };
}

describe("rowPower", () => {
    it("names the intent of the request on its way", () => {
        const idle = { redeploying: false, powering: false, running: true, settling: false };
        expect(rowPower(idle)).toBeNull();
        expect(rowPower({ ...idle, powering: true, running: false })).toBe("stopping");
        expect(rowPower({ ...idle, powering: true, running: true })).toBe("starting");
        expect(rowPower({ ...idle, redeploying: true, powering: true })).toBe("redeploying");
    });

    it("keeps saying Starting after a start until the live reading catches up", () => {
        const done = { redeploying: false, powering: false, running: true, settling: true };
        expect(rowPower(done)).toBe("starting");
        // A stop that went through has nothing to settle: Stopped is already true.
        expect(rowPower({ ...done, running: false })).toBeNull();
    });
});

describe("withPower", () => {
    it("lays a stop over a running server without touching the reading", () => {
        const server = row();
        const shown = withPower(server, "stopping");
        expect(statusOf(shown)).toBe("stopping");
        expect(shown.facts?.running).toBe(false);
        expect(server.facts?.running).toBe(true);
        // Dropping the intent is the rollback: the reading underneath is intact.
        expect(statusOf(withPower(server, null))).toBe("online");
    });

    it("lays a start over a stopped server", () => {
        const shown = withPower(row({ facts: facts({ running: false }), live: null }), "starting");
        expect(statusOf(shown)).toBe("starting");
        expect(shown.facts?.running).toBe(true);
    });

    it("leaves a redeploy's running state alone", () => {
        const shown = withPower(row(), "redeploying");
        expect(statusOf(shown)).toBe("redeploying");
        expect(shown.facts?.running).toBe(true);
    });
});

describe("transitional states", () => {
    it("have a badge and a place in the status sort", () => {
        for (const kind of ["starting", "stopping", "redeploying"] as const) {
            expect(STATUS_BADGE[kind].label).toBe(`status.${kind}`);
            expect(STATUS_ORDER).toContain(kind);
        }
    });

    it("are found by the filter they are on their way to or from", () => {
        const rows = [withPower(row({ id: "a" }), "stopping"), withPower(row({ id: "b" }), "redeploying")];
        expect(filterServers(rows, "", "", "stopped").map((server) => server.id)).toEqual(["a"]);
        expect(filterServers(rows, "", "", "starting").map((server) => server.id)).toEqual(["b"]);
    });
});

describe("powerRequestSchema", () => {
    const server = "4f1c2a3b-5d6e-4f70-8a9b-0c1d2e3f4a5b";

    it("accepts one server and one known verb", () => {
        for (const action of ["start", "stop", "restart", "redeploy"]) {
            expect(powerRequestSchema.safeParse({ server, action }).success).toBe(true);
        }
    });

    it("refuses anything else", () => {
        expect(powerRequestSchema.safeParse({ server, action: "kill" }).success).toBe(false);
        expect(powerRequestSchema.safeParse({ server: "../etc", action: "stop" }).success).toBe(false);
        expect(powerRequestSchema.safeParse({ server, action: "stop", extra: 1 }).success).toBe(false);
        expect(powerRequestSchema.safeParse(null).success).toBe(false);
    });
});

describe("requestPower", () => {
    afterEach(() => vi.unstubAllGlobals());

    function answer(response: Response | Error) {
        const fetch = vi.fn(async () => {
            if (response instanceof Error) throw response;
            return response;
        });
        vi.stubGlobal("fetch", fetch);
        return fetch;
    }

    it("posts the verb and answers nothing on success", async () => {
        const fetch = answer(Response.json({ ok: true }));
        expect(await requestPower("s", "stop", "failed")).toEqual({});
        expect(fetch).toHaveBeenCalledWith(
            "/api/apps/games/power",
            expect.objectContaining({ method: "POST", body: JSON.stringify({ server: "s", action: "stop" }) })
        );
    });

    it("passes the route's own sentence on", async () => {
        answer(Response.json({ error: "Server not found" }, { status: 400 }));
        expect(await requestPower("s", "start", "failed")).toEqual({ error: "Server not found" });
    });

    it("says the caller's words for a code, an empty answer or no answer", async () => {
        answer(Response.json({ error: "forbidden" }, { status: 403 }));
        expect(await requestPower("s", "start", "failed")).toEqual({ error: "failed" });
        answer(new Response("oops", { status: 500 }));
        expect(await requestPower("s", "start", "failed")).toEqual({ error: "failed" });
        answer(new Response("<html>sign in</html>", { status: 200 }));
        expect(await requestPower("s", "start", "failed")).toEqual({ error: "failed" });
        answer(new Error("offline"));
        expect(await requestPower("s", "start", "failed")).toEqual({ error: "failed" });
    });
});

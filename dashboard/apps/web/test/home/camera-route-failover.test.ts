/**
 * A camera whose route drops mid-stream keeps playing on another one, and comes
 * back when the better route returns.
 *
 * Driven through the real viewer entry (`cameraStream`) and the real route
 * manager, with only the edges faked: the database row, the two relays (this
 * machine's and a server on the camera's network) and the knocks. The route
 * that drops is the one the camera was configured with, as it would be for a
 * server that moved off the cameras' network.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const START = Date.UTC(2026, 0, 1, 12);

interface Row {
    id: string;
    installedAppId: string;
    vendor: string;
    reachVia: string;
    activeRoute: string | null;
    routeChangedAt: Date | null;
    enabled: boolean;
    privacy: boolean;
    power: string;
    address: string;
    rtspPort: number;
}

let row: Row;
/** What each relay does when asked for the stream: "ok", "drop" (sends a
 *  little, then the connection dies) or "down". */
let relays: Record<string, "ok" | "drop" | "down">;
let knocks: {
    local: { ok: boolean; latencyMs: number | null };
    server: { ok: boolean; latencyMs: number | null };
};
const published: string[] = [];
const released: string[] = [];

vi.mock("@polaris/db", () => ({
    prisma: {
        camera: {
            findFirst: async () => ({ ...row }),
            findMany: async () => [{ ...row }],
            count: async () => 0,
            updateMany: async ({
                where,
                data
            }: {
                where: { activeRoute: string | null };
                data: Partial<Row>;
            }) => {
                if (where.activeRoute !== row.activeRoute) return { count: 0 };
                row = { ...row, ...data };
                return { count: 1 };
            }
        },
        installedApp: {
            findMany: async () => [
                { ownerId: "owner-1", targetId: "target-local" },
                { ownerId: "owner-1", targetId: "target-home" }
            ]
        },
        deployTarget: {
            findMany: async () => [
                { id: "target-local", kind: "local", hostId: null },
                { id: "target-home", kind: "ssh", hostId: "srv-home" }
            ]
        },
        host: { findMany: async () => [{ id: "srv-home", name: "Home server" }] }
    }
}));

vi.mock("@polaris-app/places/src/lib/cameras", () => ({
    cameraTarget: async () => ({ id: row.id, reachVia: row.reachVia, activeRoute: row.activeRoute })
}));

vi.mock("@polaris-app/places/src/lib/route-probe", () => ({
    knockLocal: async () => knocks.local,
    knockFromServer: async () => new Map([["0", knocks.server]])
}));

function stream(kind: "ok" | "drop"): ReadableStream<Uint8Array> {
    let sent = false;
    return new ReadableStream<Uint8Array>({
        pull(controller) {
            if (!sent) {
                sent = true;
                controller.enqueue(new Uint8Array([1, 2, 3]));
                return;
            }
            if (kind === "drop") controller.error(new Error("route lost"));
            else controller.close();
        }
    });
}

vi.mock("@polaris-app/places/src/lib/relay", async (actual) => ({
    ...(await actual<typeof import("@polaris-app/places/src/lib/relay")>()),
    relayEndpoint: async (server: string) => ({ server, baseUrl: `http://${server}.invalid` }),
    publishCamera: async (endpoint: { server: string }) => {
        published.push(endpoint.server);
    },
    unpublishCamera: async (endpoint: { server: string }) => {
        released.push(endpoint.server);
    },
    relayTraffic: async () => null,
    relayStream: async (endpoint: { server: string }) => {
        const behavior = relays[endpoint.server] ?? "down";
        if (behavior === "down") return new Response("unavailable", { status: 503 });
        return new Response(stream(behavior), { headers: { "content-type": "video/mp4" } });
    }
}));

const live = await import("@polaris-app/places/src/lib/live");
const routing = await import("@polaris-app/places/src/lib/route-manager");
const { relayServerFor } = await import("@polaris-app/places/src/lib/relay");
const { MIN_DWELL_MS } = await import("@polaris-app/places/src/lib/camera-routes");

/** Read a live body to its end, as a player would, saying how it ended. */
async function watch(response: Response): Promise<"ended" | "dropped"> {
    const reader = response.body!.getReader();
    try {
        for (;;) {
            const { done } = await reader.read();
            if (done) return "ended";
        }
    } catch {
        return "dropped";
    }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START);
    routing.forgetRoutes();
    published.length = 0;
    released.length = 0;
    row = {
        id: "cam-1",
        installedAppId: "install-1",
        vendor: "generic",
        reachVia: "direct",
        activeRoute: null,
        routeChangedAt: null,
        enabled: true,
        privacy: false,
        power: "mains",
        address: "192.0.2.10",
        rtspPort: 554
    };
    relays = { local: "drop", "srv-home": "ok" };
    knocks = { local: { ok: false, latencyMs: null }, server: { ok: true, latencyMs: 400 } };
});

afterEach(() => {
    vi.useRealTimers();
});

describe("camera route failover", () => {
    it("moves a camera whose route dropped mid-stream onto the route that works", async () => {
        // Playing on the configured route, which then loses the camera.
        const first = await live.cameraStream("install-1", "cam-1", "main");
        expect(await watch(first)).toBe("dropped");
        expect(row.activeRoute).toBeNull();

        // The player reconnects; the dropped route no longer reaches the camera.
        relays.local = "down";
        const second = await live.cameraStream("install-1", "cam-1", "main");
        expect(await watch(second)).toBe("ended");

        expect(row.activeRoute).toBe("server:srv-home");
        expect(row.routeChangedAt?.getTime()).toBe(START);
        // Handed to the relay that can see it, and taken off the old one, so the
        // camera still gives its one connection to one relay.
        expect(published).toEqual(["srv-home"]);
        expect(released).toEqual(["local"]);
        // Every other integration follows the same column.
        expect(relayServerFor(row.reachVia, row.activeRoute)).toBe("srv-home");

        // The next viewer goes straight to the working route.
        relays.local = "ok";
        const third = await live.cameraStream("install-1", "cam-1", "main");
        expect(await watch(third)).toBe("ended");
        expect(row.activeRoute).toBe("server:srv-home");
    });

    it("refuses with the camera's own sentence when no route reaches it", async () => {
        relays = { local: "down", "srv-home": "down" };
        await expect(live.cameraStream("install-1", "cam-1", "main")).rejects.toThrow(
            "The camera is not answering"
        );
        expect(row.activeRoute).toBeNull();
    });

    it("switches back once the better route has been steady past the dwell time", async () => {
        relays.local = "down";
        await watch(await live.cameraStream("install-1", "cam-1", "main"));
        expect(row.activeRoute).toBe("server:srv-home");
        published.length = 0;
        released.length = 0;

        // This machine can see the camera again, and much closer than the server.
        knocks.local = { ok: true, latencyMs: 5 };
        const camera = () => ({ ...row });

        await routing.probeIfDue(camera(), true);
        // One good answer, and inside the dwell: kept.
        expect(row.activeRoute).toBe("server:srv-home");

        vi.setSystemTime(START + MIN_DWELL_MS + routing.VIEWING_PROBE_MS);
        await routing.probeIfDue(camera(), true);
        expect(row.activeRoute).toBe("direct");
        expect(published).toEqual(["local"]);
        expect(released).toEqual(["srv-home"]);

        // And stays there while both keep answering: no flapping.
        for (let round = 2; round < 6; round += 1) {
            vi.setSystemTime(START + MIN_DWELL_MS + round * routing.VIEWING_PROBE_MS);
            await routing.probeIfDue(camera(), true);
        }
        expect(row.activeRoute).toBe("direct");
    });

    it("lists the routes it knows and knocks only on cameras it may wake", async () => {
        const single = { ...row };
        const status = await routing.routeStatus(single);
        expect(status.active).toBe("direct");
        expect(status.routes.map((route) => [route.id, route.name])).toEqual([
            ["direct", null],
            ["server:srv-home", "Home server"]
        ]);
        expect(routing.probesInBackground({ ...single, power: "battery" })).toBe(false);
        expect(routing.probesInBackground({ ...single, vendor: "matter" })).toBe(false);
        expect(routing.probesInBackground(single)).toBe(true);
    });
});

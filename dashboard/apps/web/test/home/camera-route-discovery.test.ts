/**
 * Finding the Polaris nodes a camera can be carried through, and measuring a
 * camera from one of them.
 *
 * A node is any machine already running a camera relay - this one, another
 * Polaris server, the server behind a VPN private network - read off the
 * installs, never deployed by discovery itself. A server is asked with one SSH
 * command that knocks on the camera, and what a person typed as the camera's
 * address can never become part of that command. The route the viewer polls
 * tells a visitor the kind of route and nothing about the machines.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const executed: string[] = [];
let manages = true;

vi.mock("@polaris/db", () => ({
    prisma: {
        installedApp: {
            findMany: async () => [
                { ownerId: "owner-1", targetId: "target-local" },
                { ownerId: "owner-1", targetId: "target-cabin" },
                { ownerId: "owner-2", targetId: "target-cabin" },
                { ownerId: "owner-1", targetId: "target-vpn-gateway" },
                { ownerId: "owner-1", targetId: null }
            ]
        },
        deployTarget: {
            findMany: async () => [
                { id: "target-local", kind: "local", hostId: null },
                { id: "target-cabin", kind: "ssh", hostId: "host-cabin" },
                { id: "target-vpn-gateway", kind: "ssh", hostId: "host-gateway" }
            ]
        },
        host: {
            findMany: async () => [
                { id: "host-cabin", name: "Cabin server" },
                { id: "host-gateway", name: "Network gateway" }
            ]
        },
        camera: {
            findFirst: async () => ({
                id: "cam-1",
                installedAppId: "install-1",
                vendor: "tapo",
                reachVia: "server:host-cabin",
                activeRoute: null,
                routeChangedAt: null,
                enabled: true,
                privacy: false,
                power: "mains",
                address: "192.0.2.20",
                rtspPort: 554
            })
        }
    }
}));

vi.mock("@/lib/host-service", () => ({
    getHostConnection: async (hostId: string) => ({
        address: `${hostId}.invalid`,
        port: 22,
        username: "polaris",
        auth: { kind: "key" }
    })
}));

vi.mock("@polaris/ssh", () => ({
    openSshClient: async () => ({ end: () => undefined }),
    execCommand: async (
        _client: unknown,
        command: string,
        options: { onStdout: (chunk: Buffer) => void }
    ) => {
        executed.push(command);
        // A node that sees the first camera and not the second.
        options.onStdout(Buffer.from("0 12\n1 x\n"));
    }
}));

vi.mock("@/lib/api-session", () => ({ apiUser: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/session", () => ({
    sessionCan: async (_user: unknown, permission: string) =>
        manages && permission === "home.manage"
}));
vi.mock("@polaris-app/places/src/lib/access", () => ({
    homeInstall: async () => ({ id: "install-1", ownerId: "owner-1", name: "Home" })
}));
vi.mock("@polaris-app/places/src/lib/sharing", async (actual) => ({
    ...(await actual<typeof import("@polaris-app/places/src/lib/sharing")>()),
    mayWatchCamera: async () => true
}));

const probe = await import("@polaris-app/places/src/lib/route-probe");
const routing = await import("@polaris-app/places/src/lib/route-manager");
const api = await import("@polaris-app/places/src/routes/api/home/cameras/[id]/routes/route");

const params = { params: Promise.resolve({ id: "cam-1" }) };

beforeEach(() => {
    executed.length = 0;
    manages = true;
    routing.forgetRoutes();
});

describe("node discovery", () => {
    it("finds every machine running a relay once, this one as local", async () => {
        expect(await routing.relayServers()).toEqual([
            { serverId: "local", ownerId: "owner-1" },
            { serverId: "host-cabin", ownerId: "owner-1" },
            { serverId: "host-gateway", ownerId: "owner-1" }
        ]);
    });

    it("offers each node as a route, the configured one preferred", async () => {
        const routes = await routing.routesFor({ reachVia: "server:host-cabin", vendor: "tapo" });
        expect(routes.map((route) => [route.id, route.preferred, route.unavailable])).toEqual([
            ["server:host-cabin", true, null],
            ["direct", false, null],
            ["server:host-gateway", false, null],
            ["cloud:tapo", false, "noPermittedApi"]
        ]);
    });
});

describe("knocking from a node", () => {
    it("builds one command for every camera and nothing a person typed beyond an address", () => {
        const command = probe.serverProbeCommand([
            { key: "0", address: "192.0.2.20", port: 554 },
            { key: "1", address: "camera.lan", port: 2020 },
            { key: "2", address: "192.0.2.21; reboot", port: 554 },
            { key: "3", address: "$(reboot)", port: 554 },
            { key: "4", address: "192.0.2.22", port: 0 },
            { key: "5", address: "192.0.2.23", port: 70_000 },
            { key: "x", address: "192.0.2.24", port: 554 },
            { key: "6", address: "a..b", port: 554 }
        ]);
        expect(command).toContain("k 0 192.0.2.20 554 &");
        expect(command).toContain("k 1 camera.lan 2020 &");
        expect(command).not.toMatch(/reboot|192\.0\.2\.2[1-4]|a\.\.b/);
        expect(command.trim().endsWith("wait")).toBe(true);
        expect(probe.serverProbeCommand([{ key: "0", address: "`id`", port: 554 }])).toBe("");
    });

    it("reads what the node answered, untimed when its clock has no nanoseconds", () => {
        const answers = probe.parseProbeOutput("0 12\n1 x\n2 ?\nnoise\n3 99999999\n");
        expect(answers.get("0")).toEqual({ ok: true, latencyMs: 12 });
        expect(answers.get("1")).toEqual({ ok: false, latencyMs: null });
        expect(answers.get("2")).toEqual({ ok: true, latencyMs: null });
        expect(answers.get("3")).toEqual({ ok: true, latencyMs: null });
        expect(answers.size).toBe(4);
    });

    it("asks the node over the connection Polaris already has", async () => {
        const answers = await probe.knockFromServer("host-cabin", "owner-1", [
            { key: "0", address: "192.0.2.20", port: 554 },
            { key: "1", address: "192.0.2.30", port: 554 }
        ]);
        expect(executed).toHaveLength(1);
        expect(executed[0]).toContain("/dev/tcp/$2/$3");
        expect(answers.get("0")).toEqual({ ok: true, latencyMs: 12 });
        expect(answers.get("1")).toEqual({ ok: false, latencyMs: null });
    });

    it("refuses an address that is not one without connecting at all", async () => {
        const answers = await probe.knockFromServer("host-cabin", "owner-1", [
            { key: "0", address: "x;y", port: 554 }
        ]);
        expect(answers.size).toBe(0);
        expect(executed).toHaveLength(0);
    });
});

describe("the routes the viewer polls", () => {
    it("names the servers for whoever manages the place", async () => {
        const response = await api.GET(new Request("http://polaris.invalid"), params);
        const body = await response.json();
        expect(body.active).toBe("server:host-cabin");
        expect(body.routes.map((route: { name: string | null }) => route.name)).toEqual([
            "Cabin server",
            null,
            "Network gateway",
            null
        ]);
    });

    it("tells a visitor the kind of route and nothing about the machines", async () => {
        manages = false;
        const response = await api.GET(new Request("http://polaris.invalid"), params);
        const body = await response.json();
        expect(body.routes.every((route: { name: string | null }) => route.name === null)).toBe(
            true
        );
        expect(body.routes.map((route: { kind: string }) => route.kind)).toEqual([
            "server",
            "direct",
            "server",
            "cloud"
        ]);
        const ids = body.routes.map((route: { id: string }) => route.id);
        expect(JSON.stringify(body)).not.toMatch(/host-cabin|host-gateway/);
        expect(new Set(ids).size).toBe(ids.length);
        expect(body.active).toBe(ids[0]);
        expect(ids[1]).toBe("direct");
        const again = await (await api.GET(new Request("http://polaris.invalid"), params)).json();
        expect(again.routes.map((route: { id: string }) => route.id)).toEqual(ids);
    });

    it("does not count a visitor's stall against the route", async () => {
        manages = false;
        const response = await api.POST(
            new Request("http://polaris.invalid", {
                method: "POST",
                body: JSON.stringify({
                    droppedRatio: null,
                    width: null,
                    height: null,
                    stalled: true
                })
            }),
            { params: Promise.resolve({ id: "cam-1" }) }
        );
        expect(response.status).toBe(204);
        expect(routing.healthOf("cam-1").get("server:host-cabin")?.failures ?? 0).toBe(0);
    });

    it("takes the player's report only in its own shape", async () => {
        const post = (body: unknown) =>
            api.POST(
                new Request("http://polaris.invalid", {
                    method: "POST",
                    body: JSON.stringify(body)
                }),
                { params: Promise.resolve({ id: "cam-1" }) }
            );
        expect(
            (await post({ droppedRatio: 2, width: null, height: null, stalled: false })).status
        ).toBe(400);
        expect((await post({ stalled: false, extra: 1 })).status).toBe(400);
        expect(
            (await post({ droppedRatio: 0.05, width: 1920, height: 1080, stalled: false })).status
        ).toBe(204);
        const health = routing.healthOf("cam-1").get("server:host-cabin");
        expect(health?.samples.at(-1)).toMatchObject({
            ok: true,
            droppedRatio: 0.05,
            height: 1080
        });
        expect(
            (await post({ droppedRatio: null, width: null, height: null, stalled: true })).status
        ).toBe(204);
        expect(routing.healthOf("cam-1").get("server:host-cabin")?.failures).toBe(1);
    });
});

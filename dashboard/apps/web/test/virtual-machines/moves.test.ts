/**
 * A machine on its way between two Incus stand-ins over real TLS and real
 * WebSockets: that it arrives whole, that it is never on in both, and that
 * whatever goes wrong leaves it where it was. Against two real servers:
 * `test/e2e/virtual-machines`.
 */

import { connect } from "node:net";
import { startIncusStandIn, type StandIn } from "./incus-standin";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MoveRow } from "../../../virtual-machines/src/lib/move-store";
import { createClientIdentity } from "../../../virtual-machines/src/lib/engine/x509";

const [HERE, THERE] = ["0190a7d2-6f3e-7c11-9a0b-3c4d5e6f7a8b", "0190a7d2-6f3e-7c11-9a0b-3c4d5e6f7a8c"];
const USER = "0190a7d2-6f3e-7c11-9a0b-000000000001";
const polaris = createClientIdentity("polaris");
const target = { connectionId: HERE, name: "web-1" };
let here: StandIn;
let there: StandIn;

const kept = vi.hoisted(() => ({
    operations: [] as { instance: string; action: string; subject: string | null; status: string; failure: string | null }[],
    moves: new Map<string, MoveRow>(),
    silent: false,
    followed: [] as string[],
    shares: [] as Record<string, unknown>[],
    led: [] as unknown[],
    connections: [] as Record<string, unknown>[]
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        automations: { emitOwnAppEvent: async () => {} },
        hostService: { getHostConnection: async () => ({}) },
        machinePorts: {
            openPorts: async (ids: string[]) => ids,
            followPort: async (owner: string, id: string, at: object) => void kept.led.push({ owner, id, ...at }),
            closePort: async () => null
        }
    }
}));
// A server's SSH session, as far as here: a way to the port on it.
vi.mock("@polaris/ssh", () => ({
    openSshClient: async () => ({ end: () => {} }),
    forwardOut: (_client: object, host: string, port: number) =>
        new Promise((resolve, reject) => {
            const socket = connect({ host, port }, () => resolve(socket)).once("error", reject);
        })
}));
vi.mock("../../../virtual-machines/src/lib/share-store", () => ({
    list: async (connection?: string, name?: string) => kept.shares.filter((one) => (!connection || one.connection_id === connection) && (!name || one.instance === name)),
    placed: async (id: string, host_id: string, address: string) => void Object.assign(kept.shares.find((one) => one.share_id === id)!, { host_id, address }),
    seen: async () => {},
    forget: async (id: string) => void (kept.shares = kept.shares.filter((one) => one.share_id !== id))
}));
vi.mock("../../../virtual-machines/src/lib/i18n", () => ({ vmT: async () => (key: string) => key }));
vi.mock("../../../virtual-machines/src/lib/secrets", () => ({ openSecret: async (value: string) => value }));
vi.mock("../../../virtual-machines/src/lib/store", () => ({
    APP_ID: "virtual-machines",
    findConnection: async (id: string) => kept.connections.find((one) => one.id === id) ?? null,
    listConnections: async () => kept.connections,
    moveLicense: async () => void kept.followed.push("license"),
    forgetLicense: async () => {}
}));
vi.mock("../../../virtual-machines/src/lib/life-store", () => ({
    startOperation: async (entry: { instance: string; action: string; subject: string | null }) => String(kept.operations.push({ ...entry, status: "running", failure: null }) - 1),
    finishOperation: async (id: string, failure: string | null) => void Object.assign(kept.operations[Number(id)]!, { status: failure ? "failed" : "done", failure }),
    moveMachine: async (from: string, instance: string, to: string) => {
        kept.followed.push("history");
        for (const one of kept.shares) if (one.connection_id === from && one.instance === instance) one.connection_id = to;
    },
    releaseIdlePause: async () => {},
    touchIdle: async () => {}
}));
vi.mock("../../../virtual-machines/src/lib/move-store", () => ({
    claim: async (move: { id: string; from: string; to: string; instance: string; mode: MoveRow["mode"] }) => {
        if ([...kept.moves.values()].some((one) => one.instance === move.instance && one.from_connection === move.from)) return false;
        kept.moves.set(move.id, { id: move.id, from_connection: move.from, to_connection: move.to, instance: move.instance, mode: move.mode, stage: "copying", bytes: 0 });
        return true;
    },
    beat: async () => {},
    stage: async (id: string, stage: MoveRow["stage"]) => void kept.moves.set(id, { ...kept.moves.get(id)!, stage }),
    end: async (id: string) => void kept.moves.delete(id),
    ofConnection: async (id: string) => [...kept.moves.values()].filter((one) => one.from_connection === id || one.to_connection === id),
    isMoving: async (_connection: string, name: string) => [...kept.moves.values()].some((one) => one.instance === name),
    claimSilent: async () => (kept.silent ? [...kept.moves.values()] : [])
}));

const moves = await import("../../../virtual-machines/src/lib/moves");
const machines = await import("../../../virtual-machines/src/lib/machines");

const status = (server: StandIn, name = "web-1") => server.instances.find((one) => one.name === name)?.status ?? null;
const ended = () => vi.waitFor(() => expect(kept.operations.at(-1)?.status).not.toBe("running"), { timeout: 10_000, interval: 10 });

function machine(state: string, over: Record<string, unknown> = {}) {
    const devices = { root: { type: "disk", path: "/", pool: "default" }, eth0: { type: "nic", nictype: "bridged", parent: "br0" } };
    const config = { "limits.memory": "2GiB", "migration.stateful": "true", "volatile.eth0.hwaddr": "10:66:6a:00:00:01" };
    return { name: "web-1", type: "virtual-machine", status: state, architecture: "x86_64", profiles: ["default"], config, expanded_config: config, devices, expanded_devices: devices, disk: "d1", ...over };
}

function connection(id: string, name: string, server: StandIn) {
    return {
        id,
        name,
        address: "127.0.0.1",
        port: server.port,
        host_id: null,
        host_owner_id: null,
        project: "default",
        storage_pool: name === "Second" ? "fast" : "default",
        client_certificate: polaris.certificatePem,
        client_key_sealed: polaris.keyPem,
        server_fingerprint: server.identity.fingerprint
    };
}

/** Watches both servers for the machine being on in the two at once. */
let everInBoth = false;
let watching: ReturnType<typeof setInterval>;

beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    [here, there] = [await startIncusStandIn(), await startIncusStandIn()];
    for (const server of [here, there]) server.trusted.add(polaris.fingerprint);
    here.instances = [machine("Running")];
    Object.assign(kept, { operations: [], moves: new Map(), silent: false, followed: [], shares: [], led: [], connections: [connection(HERE, "First", here), connection(THERE, "Second", there)] });
    everInBoth = false;
    watching = setInterval(() => (everInBoth ||= status(here) === "Running" && status(there) === "Running"), 1);
});

afterEach(async () => {
    clearInterval(watching);
    vi.restoreAllMocks();
    await Promise.all([here.close(), there.close()]);
});

describe("moving a machine that is on", () => {
    it("never stops it, takes everything across whole and removes the original", async () => {
        // Ten times what may wait in memory, taken slowly at the other end.
        [here.chunks, there.chunks, there.slow] = [320, 320, true];
        expect(await moves.plan(target, THERE)).toEqual({ mode: "live", reason: null, behind: [], problems: [], newAddress: false, without: [] });
        await moves.start(USER, target, THERE, "live");
        await ended();
        expect(kept.operations).toEqual([expect.objectContaining({ instance: "web-1", action: "move", subject: "Second", status: "done" })]);
        expect([status(here), status(there), everInBoth]).toEqual([null, "Running", false]);
        const arrived = there.instances[0] as { disk: string; config: Record<string, string>; devices: Record<string, Record<string, string>> };
        expect(arrived.disk).toBe("d1");
        expect(arrived.config["volatile.eth0.hwaddr"]).toBe("10:66:6a:00:00:01");
        expect(arrived.devices.root).toEqual({ type: "disk", path: "/", pool: "fast" });
        expect(here.seen.some((one) => one.path.endsWith("/state") && one.body.toString().includes('"stop"') && one.body.toString().includes('"force":false'))).toBe(false);
        expect(kept.followed).toEqual(["history", "license"]);
        expect(kept.moves.size).toBe(0);
    });

    it("has the ports shared of it lead to its new server, or says before moving that they could not", async () => {
        const v4 = { family: "inet", address: "10.0.0.5", scope: "global" };
        here.instances = [machine("Running", { addresses: [v4] })];
        kept.shares = [{ share_id: "s1", owner_id: USER, connection_id: HERE, instance: "web-1", host_id: "h1", address: "10.0.0.5", missing_since: null }];
        expect((await moves.plan(target, THERE)).problems).toEqual(["ports"]);
        await expect(moves.start(USER, target, THERE, "live")).rejects.toThrow("move.problems.ports");
        Object.assign(kept.connections[1]!, { host_id: "h2", host_owner_id: USER });
        await moves.start(USER, target, THERE, "live");
        await vi.waitFor(() => expect(kept.led).toEqual([{ owner: USER, id: "s1", hostId: "h2", address: "10.0.0.5" }]), { timeout: 10_000 });
        expect(kept.shares[0]).toMatchObject({ connection_id: THERE, host_id: "h2" });
    });

    it.each(["refusedAtTheEnd", "cutHalfWay"] as const)("leaves it running where it was when the move breaks: %s", async (trouble) => {
        [here.trouble, there.trouble] = [trouble, trouble];
        await moves.start(USER, target, THERE, "live");
        await ended();
        expect(kept.operations[0]).toMatchObject({ status: "failed", failure: "refused" });
        expect([status(here), status(there), everInBoth]).toEqual(["Running", null, false]);
        expect(kept.moves.size).toBe(0);
    });

    it("lets nothing else be done to it meanwhile, nor moves it twice", async () => {
        [here.chunks, there.chunks, there.slow] = [320, 320, true];
        await moves.start(USER, target, THERE, "live");
        await expect(machines.power(USER, target, "stop", true)).rejects.toThrow("errors.moving");
        await expect(moves.start(USER, target, THERE, "live")).rejects.toThrow("errors.moving");
        await vi.waitFor(() => expect(kept.operations[0]?.status).toBe("done"), { timeout: 10_000 });
    });

    it("is refused, never stopped, when it can no longer keep running", async () => {
        there.extensions = [];
        expect(await moves.plan(target, THERE)).toMatchObject({ mode: "short", reason: "version", behind: ["there"] });
        await expect(moves.start(USER, target, THERE, "live")).rejects.toThrow("errors.moveChanged");
        expect(status(here)).toBe("Running");
        expect(kept.operations).toEqual([]);
    });

    it("copies one that has to stop while it runs, and stops it only for the rest", async () => {
        here.instances = [machine("Running", { type: "container" })];
        expect(await moves.plan(target, THERE)).toMatchObject({ mode: "short", reason: "container" });
        await moves.start(USER, target, THERE, "short");
        await ended();
        const order = here.seen.filter((one) => one.method !== "GET" && !one.path.includes("/operations/")).map((one) => `${one.method} ${one.path.replace("/1.0/instances/web-1", "")} ${one.body.toString().match(/"action":"\w+"/)?.[0] ?? ""}`.trim());
        expect(order).toEqual(["POST", 'PUT /state "action":"stop"', "POST", "DELETE"]);
        expect([status(here), status(there), everInBoth]).toEqual([null, "Running", false]);
    });

    it("starts it again where it was when the second half fails", async () => {
        here.instances = [machine("Running", { type: "container" })];
        there.failOperationOf = "PUT /1.0/instances/web-1/state";
        // The stand-in changes the state before the operation fails, so the failure is of the whole step.
        await moves.start(USER, target, THERE, "short");
        await ended();
        expect(status(here) === "Running" || status(there) === "Running").toBe(true);
        expect(everInBoth).toBe(false);
    });

    it("moves one that is off, which stays off", async () => {
        here.instances = [machine("Stopped")];
        await moves.start(USER, target, THERE, "off");
        await ended();
        expect([status(here), status(there)]).toEqual([null, "Stopped"]);
    });
});

describe("a move Polaris did not live to finish", () => {
    const interrupted = (over: Partial<MoveRow> = {}) => {
        kept.operations.push({ instance: "web-1", action: "move", subject: "Second", status: "running", failure: null });
        kept.moves.set("0", { id: "0", from_connection: HERE, to_connection: THERE, instance: "web-1", mode: "live", stage: "copying", bytes: 0, ...over });
        kept.silent = true;
    };

    it("is finished when it already runs there", async () => {
        here.instances = [machine("Frozen")];
        there.instances = [machine("Running")];
        interrupted();
        await moves.recover();
        expect([status(here), status(there), kept.operations[0]?.status]).toEqual([null, "Running", "done"]);
    });

    it("is undone when it does not, and the original runs again", async () => {
        here.instances = [machine("Frozen")];
        there.instances = [machine("Stopped")];
        interrupted();
        await moves.recover();
        expect([status(here), status(there), kept.operations[0]?.failure]).toEqual(["Running", null, "interrupted"]);
        expect(kept.moves.size).toBe(0);
    });

    it("waits for a server that does not answer, touching nothing", async () => {
        there.instances = [machine("Running")];
        here.instances = [machine("Frozen")];
        interrupted();
        there.down = true;
        await moves.recover();
        expect([status(here), kept.moves.size, kept.operations[0]?.status]).toEqual(["Frozen", 1, "running"]);
        there.down = false;
        await moves.recover();
        expect([status(here), kept.moves.size, kept.operations[0]?.status]).toEqual([null, 0, "done"]);
    });

    it("removes nothing when somebody turned the original on again", async () => {
        there.instances = [machine("Running")];
        interrupted({ stage: "cleaning" });
        await moves.recover();
        expect([status(here), status(there), kept.operations[0]?.failure, kept.moves.size]).toEqual(["Running", "Running", "conflict", 0]);
    });
});

describe("what is in the way", () => {
    it.each([
        ["nameTaken", () => (there.instances = [machine("Stopped")])],
        ["profile", () => (there.profiles = [])],
        ["network", () => (there.networks = {})],
        ["memory", () => (there.memory = { total: 2 * 1024 ** 3, used: 1024 ** 3 })],
        ["paused", () => (here.instances = [machine("Frozen")])],
        ["hardware", () => (here.instances = [machine("Running", { devices: { gpu0: { type: "gpu" } } })])],
        ["disk", () => (here.instances = [machine("Running", { devices: { data: { type: "disk", path: "/data", source: "files", pool: "default" } } })])]
    ])("%s", async (problem, set) => {
        set();
        expect((await moves.plan(target, THERE)).problems).toEqual([problem]);
        await expect(moves.start(USER, target, THERE, "live")).rejects.toThrow(`move.problems.${problem}`);
        expect(kept.operations).toEqual([]);
    });

    it("says the address changes on a network each server has of its own", async () => {
        const own = (address: string) => ({ br0: { type: "bridge", managed: true, config: { "ipv4.address": address } } });
        [here.networks, there.networks] = [own("10.1.0.1/24"), own("10.2.0.1/24")];
        expect(await moves.plan(target, THERE)).toMatchObject({ mode: "live", newAddress: true, problems: [] });
    });

    it("leaves the installer's disc behind, which needs a stop", async () => {
        here.instances = [machine("Running", { devices: { install: { type: "disk", pool: "default", source: "win11" } } })];
        expect(await moves.plan(target, THERE)).toMatchObject({ mode: "short", reason: "installer", without: ["install"], problems: [] });
    });
});

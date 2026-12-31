/**
 * The ports of a machine that are on addresses of their own, from what the screen asks
 * down to an Incus stand-in over real TLS: each leads to the machine's own card, follows
 * it, and is closed when it is gone and not before. What sharing a port starts on the
 * servers is `test/deploy/wireguard/machine-ports.test.ts`.
 */

import { startIncusStandIn, type StandIn } from "./incus-standin";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShareRow } from "../../../virtual-machines/src/lib/share-store";
import { createClientIdentity } from "../../../virtual-machines/src/lib/engine/x509";

const CONNECTION = "0190a7d2-6f3e-7c11-9a0b-3c4d5e6f7a8b";
const HOST = "0190a7d2-6f3e-7c11-9a0b-0000000000aa";
const OWNER = "0190a7d2-6f3e-7c11-9a0b-000000000001";
const SHARE = "0190a7d2-6f3e-7c11-9a0b-0000000000bb";
const target = { connectionId: CONNECTION, name: "web-1" };
const polaris = createClientIdentity("polaris");
let incus: StandIn;

const kept = vi.hoisted(() => ({
    connections: [] as Record<string, unknown>[],
    rows: [] as ShareRow[],
    moving: [] as { instance: string }[],
    alive: true,
    fail: false,
    asked: [] as unknown[]
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        machinePorts: {
            openPort: async (at: object, label: string, input: unknown) => {
                kept.asked.push({ open: at, label, input });
                return kept.fail ? { error: "No free share port." } : { id: SHARE };
            },
            closePort: async (_owner: string, id: string, actor: string | null) => {
                kept.asked.push({ close: id, actor });
                return kept.fail ? "It could not be cleaned up." : null;
            },
            openPorts: async (ids: string[]) => (kept.alive ? ids : []),
            followPort: async (_owner: string, id: string, at: object) => {
                kept.asked.push({ follow: id, ...at });
                if (kept.fail) throw new Error("unreachable");
            }
        }
    }
}));
vi.mock("../../../virtual-machines/src/lib/i18n", () => ({ vmT: async () => (key: string) => key }));
vi.mock("../../../virtual-machines/src/lib/secrets", () => ({ openSecret: async (value: string) => value }));
vi.mock("../../../virtual-machines/src/lib/store", () => ({
    APP_ID: "virtual-machines",
    findConnection: async (id: string) => kept.connections.find((one) => one.id === id) ?? null,
    listConnections: async () => kept.connections
}));
vi.mock("../../../virtual-machines/src/lib/move-store", () => ({ ofConnection: async () => kept.moving }));
vi.mock("../../../virtual-machines/src/lib/share-store", () => ({
    list: async (connection?: string, name?: string) => kept.rows.filter((one) => (!connection || one.connection_id === connection) && (!name || one.instance === name)),
    add: async (row: ShareRow) => void kept.rows.push({ ...row, missing_since: null }),
    forget: async (id: string) => void (kept.rows = kept.rows.filter((one) => one.share_id !== id)),
    placed: async (id: string, host_id: string, address: string) => void (kept.rows = kept.rows.map((one) => (one.share_id === id ? { ...one, host_id, address } : one))),
    seen: async (id: string, there: boolean) =>
        void (kept.rows = kept.rows.map((one) => (one.share_id === id ? { ...one, missing_since: there ? null : (one.missing_since ?? new Date()) } : one)))
}));
// The stand-in is reached directly; the server it is on is only a name here.
vi.mock("../../../virtual-machines/src/lib/reach", async (original) => {
    const real = await original<typeof import("../../../virtual-machines/src/lib/reach")>();
    const direct = (row: object) => real.engineFor({ ...row, host_id: null, host_owner_id: null } as never);
    return {
        ...real,
        engineFor: direct,
        withEngine: async (id: string, work: (engine: unknown) => Promise<unknown>) => {
            const engine = await direct(kept.connections.find((one) => one.id === id)!);
            try {
                return await work(engine);
            } finally {
                engine.close();
            }
        }
    };
});

const shares = await import("../../../virtual-machines/src/lib/shares");

const v4 = (address: string) => ({ family: "inet", address, scope: "global" });

function machine(address: string, status = "Running") {
    return {
        name: "web-1",
        type: "virtual-machine",
        status,
        architecture: "x86_64",
        profiles: ["default"],
        config: { "volatile.eth0.hwaddr": "10:66:6A:00:00:01" },
        expanded_config: {},
        devices: {},
        expanded_devices: {},
        addresses: [{ family: "inet6", address: "fd42::5", scope: "global" }, v4(address)],
        // Containers run inside it: a network Incus knows nothing of, listed first.
        inside: { "br-1": { hwaddr: "02:42:00:00:00:01", addresses: [v4("172.17.0.1")] } }
    };
}

const row = (over: Partial<ShareRow> = {}): ShareRow => ({ share_id: SHARE, owner_id: OWNER, connection_id: CONNECTION, instance: "web-1", host_id: HOST, address: "10.0.0.5", missing_since: null, ...over });

beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    incus = await startIncusStandIn();
    incus.trusted.add(polaris.fingerprint);
    incus.instances = [machine("10.0.0.5")];
    Object.assign(kept, { rows: [], moving: [], alive: true, fail: false, asked: [] });
    kept.connections = [
        {
            id: CONNECTION,
            name: "Rack",
            address: "127.0.0.1",
            port: incus.port,
            host_id: HOST,
            host_owner_id: OWNER,
            project: "default",
            storage_pool: "default",
            client_certificate: polaris.certificatePem,
            client_key_sealed: polaris.keyPem,
            server_fingerprint: incus.identity.fingerprint
        }
    ];
});

afterEach(async () => {
    vi.restoreAllMocks();
    await incus.close();
});

describe("opening one", () => {
    it("leads to the machine's own card, never to a network inside it", async () => {
        expect(await shares.open(OWNER, target, { port: 3000 })).toEqual({ error: null });
        expect(kept.asked).toEqual([{ open: { hostId: HOST, address: "10.0.0.5" }, label: "web-1", input: { port: 3000 } }]);
        expect(kept.rows).toEqual([row()]);
    });

    it("passes on why it was refused, and keeps nothing", async () => {
        kept.fail = true;
        expect(await shares.open(OWNER, target, {})).toEqual({ error: "No free share port." });
        expect(kept.rows).toEqual([]);
    });

    it("is for whoever added the server, and for a machine with an address", async () => {
        await expect(shares.open("0190a7d2-6f3e-7c11-9a0b-000000000002", target, {})).rejects.toThrow("errors.portsNotYours");
        incus.instances = [{ ...machine("10.0.0.5"), addresses: [] }];
        await expect(shares.open(OWNER, target, {})).rejects.toThrow("errors.noAddress");
        expect(kept.asked).toEqual([]);
    });
});

describe("the minute's look", () => {
    it("touches nothing while the machine is where it was", async () => {
        kept.rows = [row()];
        await shares.follow();
        expect(kept.asked).toEqual([]);
    });

    it("leads to its new address, or its new server, and tries again when it could not", async () => {
        kept.rows = [row({ address: "10.0.0.4" })];
        kept.fail = true;
        await shares.follow();
        expect(kept.rows[0]!.address).toBe("10.0.0.4");
        kept.fail = false;
        await shares.follow();
        expect(kept.rows).toEqual([row()]);
        kept.rows = [row({ host_id: OWNER })];
        await shares.follow();
        expect(kept.rows).toEqual([row()]);
        expect(kept.asked).toHaveLength(3);
        expect(kept.asked.at(-1)).toEqual({ follow: SHARE, hostId: HOST, address: "10.0.0.5" });
    });

    it("leaves one that is off, or on its way elsewhere, as it is", async () => {
        kept.rows = [row({ address: "10.0.0.4" })];
        incus.instances = [machine("10.0.0.5", "Stopped")];
        await shares.follow();
        incus.instances = [];
        kept.moving = [{ instance: "web-1" }];
        await shares.follow();
        expect(kept.asked).toEqual([]);
        expect(kept.rows[0]!.missing_since).toBeNull();
    });

    it("closes what is shared of a machine only once it has been gone a while", async () => {
        kept.rows = [row()];
        incus.instances = [];
        await shares.follow();
        expect(kept.asked).toEqual([]);
        // Back from a backup, with the same name.
        incus.instances = [machine("10.0.0.5")];
        await shares.follow();
        expect(kept.rows[0]!.missing_since).toBeNull();
        incus.instances = [];
        await shares.follow();
        await shares.follow(undefined, () => Date.now() + 11 * 60_000);
        expect(kept.asked).toEqual([{ close: SHARE, actor: null }]);
        expect(kept.rows).toEqual([]);
    });

    it("forgets one that was stopped elsewhere, and closes those of a hypervisor that was disconnected", async () => {
        kept.rows = [row()];
        kept.alive = false;
        await shares.follow();
        expect(kept.rows).toEqual([]);
        expect(kept.asked).toEqual([]);
        Object.assign(kept, { rows: [row()], alive: true, connections: [] });
        await shares.follow();
        expect(kept.asked).toEqual([{ close: SHARE, actor: null }]);
    });
});

describe("a deleted machine", () => {
    it("has its ports closed at once, and later when they cannot be", async () => {
        kept.rows = [row()];
        kept.fail = true;
        await shares.closeAll(OWNER, target);
        expect(kept.rows).toHaveLength(1);
        kept.fail = false;
        await shares.closeAll(OWNER, target);
        expect(kept.rows).toEqual([]);
        expect(kept.asked.at(-1)).toEqual({ close: SHARE, actor: OWNER });
    });
});

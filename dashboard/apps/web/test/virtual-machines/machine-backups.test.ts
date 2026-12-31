/**
 * Whole machines in Backups, from the source Backups calls down to an Incus API
 * stand-in over real TLS: a machine is copied while it runs, one put back takes the
 * place of the one there is, and whatever goes wrong leaves that one running. Against
 * a real server: `test/e2e/virtual-machines`.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { startIncusStandIn, type StandIn } from "./incus-standin";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClientIdentity } from "../../../virtual-machines/src/lib/engine/x509";

const CONNECTION = "0190a7d2-6f3e-7c11-9a0b-3c4d5e6f7a8b";
const MACHINE = "0190a7d2-6f3e-7c11-9a0b-3c4d5e6f7a99";
const OWNER = "0190a7d2-6f3e-7c11-9a0b-000000000001";
const polaris = createClientIdentity("polaris");
let incus: StandIn;

const kept = vi.hoisted(() => ({
    managers: [] as string[],
    operations: [] as { action: string; status: string; failure: string | null }[],
    connections: [] as Record<string, unknown>[]
}));

class SourceUnavailableError extends Error {}

vi.mock("@polaris/app-host", () => ({
    host: {
        automations: { emitOwnAppEvent: async () => {} },
        accessHolders: { usersWithPermission: async () => kept.managers },
        backupsSchemas: { buildSelector: (kind: string, parts: string[]) => [kind, ...parts].join(":") },
        backupsSourcesTypes: {
            SourceUnavailableError,
            stageDir: () => mkdtemp(join(tmpdir(), "polaris-vm-")),
            stagedFrom: async (dir: string, path: string, fileName: string, metadata: object) => ({
                path,
                fileName,
                metadata,
                sizeBytes: (await stat(path)).size,
                cleanup: () => rm(dir, { recursive: true, force: true })
            })
        }
    }
}));
vi.mock("../../../virtual-machines/src/lib/i18n", () => ({ vmT: async () => (key: string) => key }));
vi.mock("../../../virtual-machines/src/lib/secrets", () => ({ openSecret: async (value: string) => value }));
vi.mock("../../../virtual-machines/src/lib/store", () => ({
    APP_ID: "virtual-machines",
    findConnection: async (id: string) => kept.connections.find((one) => one.id === id) ?? null,
    listConnections: async () => kept.connections,
    forgetLicense: async () => {}
}));
vi.mock("../../../virtual-machines/src/lib/move-store", () => ({ isMoving: async () => false }));
vi.mock("../../../virtual-machines/src/lib/backup-store", () => ({
    numberMachines: async (connection_id: string, names: string[]) => names.map((instance) => ({ id: MACHINE, connection_id, instance })),
    findProtectable: async (id: string) => (id === MACHINE ? { id, connection_id: CONNECTION, instance: "web-1" } : null)
}));
vi.mock("../../../virtual-machines/src/lib/life-store", () => ({
    startOperation: async (entry: { action: string }) => String(kept.operations.push({ action: entry.action, status: "running", failure: null }) - 1),
    finishOperation: async (id: string, failure: string | null) => void Object.assign(kept.operations[Number(id)]!, { status: failure ? "failed" : "done", failure }),
    touchIdle: async () => {}
}));

const backups = await import("../../../virtual-machines/src/lib/backups");

const resource = { id: "r", ownerId: OWNER, kind: "virtual-machine", selector: `virtual-machine:${MACHINE}`, name: "web-1", config: {} };
const names = () => incus.instances.map((one) => `${one.name} ${one.status}`);
const setting = (name: string, key: string) => (incus.instances.find((one) => one.name === name)?.config as Record<string, string>)[key];
const file = (text = "the archive") => new Blob([text]).stream() as ReadableStream<Uint8Array>;

beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    incus = await startIncusStandIn();
    incus.trusted.add(polaris.fingerprint);
    const config = { "volatile.eth0.hwaddr": "10:66:6a:00:00:01", "volatile.cloud-init.instance-id": "i-1", "boot.autostart": "true", "snapshots.schedule": "@daily" };
    const devices = { root: { type: "disk", path: "/", pool: "default", size: "20GiB" } };
    incus.instances = [{ name: "web-1", type: "virtual-machine", status: "Running", config, devices, created_at: "2026-12-01T00:00:00Z" }];
    Object.assign(kept, { managers: [OWNER], operations: [] });
    kept.connections = [
        {
            id: CONNECTION,
            name: "Rack",
            address: "127.0.0.1",
            port: incus.port,
            host_id: null,
            host_owner_id: null,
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

describe("a machine copied whole", () => {
    it("carries on, and nothing of the copying is left on its server", async () => {
        const staged = await backups.produce(resource);
        expect(await readFile(staged.path, "utf8")).toBe("archive of web-1");
        expect(staged.metadata).toMatchObject({
            running: true,
            config: { "volatile.eth0.hwaddr": "10:66:6a:00:00:01", "volatile.cloud-init.instance-id": "i-1", "boot.autostart": "true", "snapshots.schedule": "@daily" }
        });
        await staged.cleanup();
        expect(names()).toEqual(["web-1 Running"]);
        expect(incus.archives.size).toBe(0);
        const copied = incus.seen.find((one) => one.method === "POST" && one.path === "/1.0/instances")!;
        // Never started, not even by its server coming back from a restart.
        expect(JSON.parse(copied.body.toString())).toMatchObject({ start: false, config: { "boot.autostart": "false" } });
        expect(kept.operations).toEqual([{ action: "backup", status: "done", failure: null }]);
    });

    it("is refused, not half kept, when the file stops short or there is no room", async () => {
        incus.cutDownloads = true;
        await expect(backups.produce(resource)).rejects.toThrow("engine.unreachable");
        incus.cutDownloads = false;
        incus.space = { total: 100 * 1024 ** 3, used: 95 * 1024 ** 3 };
        await expect(backups.produce(resource)).rejects.toThrow("errors.backupSpace");
        expect(names()).toEqual(["web-1 Running"]);
        expect(incus.archives.size).toBe(0);
    });

    it("is only for who may manage machines", async () => {
        expect(await backups.discover(OWNER)).toMatchObject([{ name: "web-1", context: "Rack", target: { kind: "virtual-machine", installedAppId: MACHINE } }]);
        kept.managers = [];
        expect(await backups.discover(OWNER)).toEqual([]);
        await expect(backups.produce(resource)).rejects.toThrow("errors.backupNotAllowed");
        kept.managers = [OWNER];
        await expect(backups.restore(resource, file(), {}, "somebody-else")).rejects.toThrow("errors.backupNotAllowed");
    });
});

describe("a machine put back", () => {
    const metadata = { running: true, usedBytes: 1024, config: { "volatile.eth0.hwaddr": "10:66:6a:00:00:01", "boot.autostart": "true", "limits.cpu": "99" } };

    it("takes the place and the address of the one there is, which is left off beside it", async () => {
        await backups.restore(resource, file(), metadata, OWNER);
        const aside = incus.instances.find((one) => one.name !== "web-1")!;
        expect(aside).toMatchObject({ status: "Stopped", name: expect.stringMatching(/^web-1-before-[0-9a-f]{8}$/) });
        expect(setting(aside.name as string, "volatile.eth0.hwaddr")).toBe("");
        expect(setting(aside.name as string, "boot.autostart")).toBe("false");
        expect(incus.instances.find((one) => one.name === "web-1")).toMatchObject({ status: "Running", archive: "the archive" });
        expect(setting("web-1", "volatile.eth0.hwaddr")).toBe("10:66:6a:00:00:01");
        // Only what makes it itself comes from outside its file.
        expect(setting("web-1", "limits.cpu")).toBeUndefined();
    });

    it("changes nothing when it does not arrive, or does not start", async () => {
        incus.failOperationOf = "POST /1.0/instances";
        await expect(backups.restore(resource, file(), metadata, OWNER)).rejects.toThrow("engine.refused");
        expect(names()).toEqual(["web-1 Running"]);
        incus.failOperationOf = null;
        incus.wontStart = "the archive";
        await expect(backups.restore(resource, file(), metadata, OWNER)).rejects.toThrow("engine.refused");
        expect(names()).toEqual(["web-1 Running"]);
        expect(incus.instances[0]!.archive).toBeUndefined();
        expect(setting("web-1", "volatile.eth0.hwaddr")).toBe("10:66:6a:00:00:01");
        expect(setting("web-1", "boot.autostart")).toBe("true");
    });

    it("comes back when it was deleted, off when it was off", async () => {
        incus.instances = [];
        await backups.restore(resource, file(), { ...metadata, running: false }, OWNER);
        expect(names()).toEqual(["web-1 Stopped"]);
        incus.instances = [];
        await backups.restore(resource, file(), metadata, OWNER);
        expect(names()).toEqual(["web-1 Running"]);
    });
});

it("clears what a copy cut short left, a day later", async () => {
    const left = (name: string, created_at: string) => ({ name, type: "container", status: "Stopped", config: {}, devices: {}, created_at });
    incus.instances.push(left("polaris-backup-0000aaaa", "2026-01-01T00:00:00Z"), left("polaris-backup-0000bbbb", new Date().toISOString()));
    expect((await backups.discover(OWNER)).map((one) => one.name)).toEqual(["web-1"]);
    await backups.clearLeftovers();
    expect(incus.instances.map((one) => one.name)).toEqual(["web-1", "polaris-backup-0000bbbb"]);
});

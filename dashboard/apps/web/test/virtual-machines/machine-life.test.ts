/**
 * What a machine goes through, from the operations the screens and tools call
 * down to an Incus API stand-in over real TLS: copying one that is on, resizing,
 * working inside one, and pausing the ones nobody uses. Only the app's own
 * tables are kept in memory here; no real Incus ran.
 */

import { startIncusStandIn, type StandIn } from "./incus-standin";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClientIdentity } from "../../../virtual-machines/src/lib/engine/x509";
import type { IdleRow } from "../../../virtual-machines/src/lib/life-store";

const CONNECTION = "0190a7d2-6f3e-7c11-9a0b-3c4d5e6f7a8b";
const USER = "0190a7d2-6f3e-7c11-9a0b-000000000001";
const polaris = createClientIdentity("polaris");
let incus: StandIn;

const kept = vi.hoisted(() => ({
    operations: [] as { instance: string; action: string; subject: string | null; actorId: string | null; status: string; failure: string | null }[],
    idle: new Map<string, Record<string, unknown>>(),
    events: [] as { name: string; payload: { instance: string } }[],
    connections: [] as Record<string, unknown>[]
}));

vi.mock("@polaris/app-host", () => ({
    host: { automations: { emitOwnAppEvent: async (event: (typeof kept.events)[number]) => void kept.events.push(event) } }
}));
vi.mock("../../../virtual-machines/src/lib/i18n", () => ({ vmT: async () => (key: string) => key }));
vi.mock("../../../virtual-machines/src/lib/secrets", () => ({ openSecret: async (value: string) => value, sealSecret: async (value: string) => value }));
vi.mock("../../../virtual-machines/src/lib/store", () => ({
    APP_ID: "virtual-machines",
    findConnection: async (id: string) => kept.connections.find((one) => one.id === id) ?? null,
    listConnections: async () => kept.connections,
    forgetLicense: async () => {}
}));
vi.mock("../../../virtual-machines/src/lib/move-store", () => ({ isMoving: async () => false, ofConnection: async () => [] }));
vi.mock("../../../virtual-machines/src/lib/life-store", () => ({
    startOperation: async (entry: { connectionId: string; instance: string; action: string; subject: string | null; actorId: string | null }) =>
        String(kept.operations.push({ ...entry, status: "running", failure: null }) - 1),
    finishOperation: async (id: string, failure: string | null) => void Object.assign(kept.operations[Number(id)]!, { status: failure ? "failed" : "done", failure }),
    listIdle: async () => [...kept.idle.values()],
    findIdle: async (_connection: string, name: string) => kept.idle.get(name) ?? null,
    saveIdle: async () => {},
    forgetIdle: async (_connection: string, name: string) => void kept.idle.delete(name),
    touchIdle: async (_connection: string, name: string) => void (kept.idle.has(name) && Object.assign(kept.idle.get(name)!, { active_at: new Date(), paused_at: null })),
    releaseIdlePause: async (_connection: string, name: string) => void (kept.idle.has(name) && Object.assign(kept.idle.get(name)!, { paused_at: null })),
    recordReading: async (_connection: string, name: string, reading: { at: Date; cpuSeconds: number; networkBytes: number }, activeAt: Date) =>
        void Object.assign(kept.idle.get(name)!, { read_at: reading.at, cpu_seconds: reading.cpuSeconds, network_bytes: reading.networkBytes, active_at: activeAt, paused_at: null }),
    claimIdlePause: async (_connection: string, name: string, activeAt: Date) => {
        const row = kept.idle.get(name) as unknown as IdleRow;
        if (row.paused_at || row.active_at > activeAt) return false;
        Object.assign(row, { paused_at: new Date() });
        return true;
    }
}));

const machines = await import("../../../virtual-machines/src/lib/machines");
const { pauseUnused } = await import("../../../virtual-machines/src/lib/idle-pass");
const { vmMcpTools } = await import("../../../virtual-machines/src/lib/mcp-tools");

const target = { connectionId: CONNECTION, name: "web-1" };
const statusOf = (name: string) => incus.instances.find((one) => one.name === name)?.status;
const writes = () => incus.seen.filter((one) => one.method !== "GET").map((one) => `${one.method} ${one.path}`);

function machine(name: string, status: string) {
    return { name, type: "container", status, config: { "limits.cpu": "2", "limits.memory": "2GiB" }, devices: { root: { type: "disk", path: "/", pool: "default", size: "20GiB" } } };
}

beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    incus = await startIncusStandIn();
    incus.trusted.add(polaris.fingerprint);
    incus.instances = [machine("web-1", "Running")];
    Object.assign(kept, { operations: [], events: [], idle: new Map() });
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

describe("copying", () => {
    it("copies one that is on from a moment of its disk, and leaves no snapshot behind", async () => {
        await machines.copy(USER, target, "web-2", null);
        expect(writes()).toEqual([
            "POST /1.0/instances/web-1/snapshots",
            "POST /1.0/instances",
            expect.stringMatching(/^DELETE \/1\.0\/instances\/web-1\/snapshots\/polaris-copy-[0-9a-f]{8}$/)
        ]);
        expect(statusOf("web-1")).toBe("Running");
        expect(statusOf("web-2")).toBe("Running");
        expect(kept.operations).toEqual([expect.objectContaining({ instance: "web-1", action: "copy", subject: "web-2", actorId: USER, status: "done" })]);
        expect(kept.events).toEqual([expect.objectContaining({ name: "virtual-machines.instance-created", payload: expect.objectContaining({ instance: "web-2" }) })]);
    });

    it("has a virtual machine write down what it holds before its disk is copied", async () => {
        incus.instances = [{ ...machine("web-1", "Running"), type: "virtual-machine" }];
        await machines.copy(USER, target, "web-2", null);
        const asked = writes();
        const exec = incus.seen.find((one) => one.path === "/1.0/instances/web-1/exec");
        expect(JSON.parse(exec!.body.toString()).command).toEqual(["sync"]);
        expect(asked[0]).toBe("POST /1.0/instances/web-1/exec");
        expect(asked.indexOf("POST /1.0/instances/web-1/snapshots")).toBeGreaterThan(0);
        expect(statusOf("web-2")).toBe("Running");
    });

    it("copies one that is off as it is", async () => {
        incus.instances = [{ ...machine("web-1", "Stopped"), type: "virtual-machine" }];
        await machines.copy(USER, target, "web-2", null);
        expect(writes()).toEqual(["POST /1.0/instances"]);
    });

    it("removes the snapshot it took when the copy fails, and says so in the history", async () => {
        incus.failOperationOf = "POST /1.0/instances";
        await expect(machines.copy(USER, target, "web-2", null)).rejects.toMatchObject({ code: "refused" });
        expect(writes().at(-1)).toMatch(/^DELETE .*\/snapshots\/polaris-copy-/);
        expect(kept.operations).toEqual([expect.objectContaining({ action: "copy", status: "failed", failure: "refused" })]);
        expect(kept.events).toEqual([
            expect.objectContaining({ name: "virtual-machines.operation-failed", payload: expect.objectContaining({ instance: "web-1", action: "copy", reason: "refused" }) })
        ]);
    });

    it("copies one that is off, or a snapshot, as it is", async () => {
        incus.instances = [machine("web-1", "Stopped")];
        await machines.copy(USER, target, "web-2", null);
        await machines.copy(USER, target, "web-3", "before");
        expect(writes()).toEqual(["POST /1.0/instances", "POST /1.0/instances"]);
        expect(JSON.parse(incus.seen.filter((one) => one.method === "POST").at(-1)!.body.toString()).source.source).toBe("web-1/before");
    });
});

describe("changing", () => {
    it("grows a disk and never makes it smaller", async () => {
        await expect(machines.resize(USER, { ...target, cpus: 2, memoryMiB: 2048, diskGiB: 10 })).rejects.toThrow("errors.diskShrink");
        expect(writes()).toEqual([]);
        await machines.resize(USER, { ...target, cpus: 4, memoryMiB: 2048, diskGiB: 20 });
        const patch = incus.seen.find((one) => one.method === "PATCH")!;
        expect(JSON.parse(patch.body.toString())).toEqual({ config: { "limits.cpu": "4", "limits.memory": "2048MiB" } });
    });

    it("deletes one that is on by turning it off first", async () => {
        await machines.remove(USER, target);
        expect(incus.instances).toEqual([]);
        expect(kept.operations.at(-1)).toMatchObject({ action: "delete", status: "done" });
    });

    it("resumes a paused one to shut it down cleanly", async () => {
        incus.instances = [machine("web-1", "Frozen")];
        await machines.power(USER, target, "stop", false);
        expect(statusOf("web-1")).toBe("Stopped");
    });

    it("makes a virtual machine able to move while it runs, at its next start", async () => {
        const vm = (status: string, config = {}) => ({ ...machine("web-1", status), type: "virtual-machine", config, expanded_config: config });
        const movable = () => (incus.instances[0]!.config as Record<string, string>)["migration.stateful"];
        incus.instances = [vm("Stopped")];
        await machines.power(USER, target, "start", false);
        expect([statusOf("web-1"), movable()]).toEqual(["Running", "true"]);
        incus.instances = [vm("Running")];
        await machines.power(USER, target, "restart", false);
        expect([statusOf("web-1"), movable()]).toEqual(["Running", "true"]);
        // Its server cannot run it so: it runs as it did.
        incus.instances = [vm("Stopped")];
        incus.refusesMovable = true;
        await machines.power(USER, target, "start", false);
        expect([statusOf("web-1"), movable()]).toEqual(["Running", ""]);
        // Somebody said no.
        incus.instances = [vm("Stopped", { "migration.stateful": "false" })];
        await machines.power(USER, target, "start", false);
        expect(movable()).toBe("false");
    });

    it("keeps why something failed as a code, never the hypervisor's words", async () => {
        incus.failNextOperation = true;
        await expect(machines.power(USER, target, "restart", false)).rejects.toMatchObject({ code: "refused" });
        expect(kept.operations.at(-1)).toMatchObject({ action: "restart", status: "failed", failure: "refused" });
        expect(JSON.stringify(kept.operations)).not.toContain("boom");
    });
});

describe("working inside", () => {
    const idle = (paused: Date | null) => kept.idle.set("web-1", { connection_id: CONNECTION, instance: "web-1", minutes: 15, read_at: null, cpu_seconds: null, network_bytes: null, active_at: new Date(0), paused_at: paused });

    it("runs a command, and never writes the command into the history", async () => {
        incus.command = { code: 0, stdout: "ok", stderr: "" };
        const result = await machines.run(USER, target, "echo $SECRET", 60);
        expect(result.stdout).toBe("ok");
        expect(JSON.parse(incus.seen.find((one) => one.path.endsWith("/exec"))!.body.toString()).command).toEqual(["timeout", "-k", "5", "60", "sh", "-c", "echo $SECRET"]);
        expect(JSON.stringify(kept.operations)).not.toContain("SECRET");
    });

    it("brings back one that was paused for lack of use", async () => {
        incus.instances = [machine("web-1", "Frozen")];
        idle(new Date());
        incus.files = { "/etc/hostname": "web-1" };
        await machines.readPath(target, "/etc/hostname");
        expect(statusOf("web-1")).toBe("Running");
        expect(kept.idle.get("web-1")!.paused_at).toBeNull();
    });

    it("leaves one somebody paused as they left it", async () => {
        incus.instances = [machine("web-1", "Frozen")];
        idle(null);
        await expect(machines.run(USER, target, "true", 60)).rejects.toThrow("errors.paused");
        expect(statusOf("web-1")).toBe("Frozen");
    });

    it("says it is off instead of starting it", async () => {
        incus.instances = [machine("web-1", "Stopped")];
        await expect(machines.readPath(target, "/")).rejects.toThrow("errors.notRunning");
    });
});

describe("pausing what nobody uses", () => {
    const START = Date.parse("2026-12-29T10:00:00Z");
    const at = (minutes: number) => () => new Date(START + minutes * 60_000);
    const row = (over: Record<string, unknown> = {}) =>
        kept.idle.set("web-1", { connection_id: CONNECTION, instance: "web-1", minutes: 15, read_at: null, cpu_seconds: null, network_bytes: null, active_at: at(0)(), paused_at: null, ...over });

    async function minutes(from: number, to: number) {
        for (let minute = from; minute <= to; minute += 1) await pauseUnused(at(minute));
    }

    it("pauses after the whole wait without use, and not a minute before", async () => {
        row();
        await minutes(0, 14);
        expect(statusOf("web-1")).toBe("Running");
        await minutes(15, 15);
        expect(statusOf("web-1")).toBe("Frozen");
        expect(kept.operations).toEqual([expect.objectContaining({ action: "pause", subject: "idle", actorId: null, status: "done" })]);
    });

    it("starts the wait again when it works or is talked to", async () => {
        row();
        await minutes(0, 10);
        incus.counters["web-1"] = { cpu: 30, bytes: 0 };
        await minutes(11, 20);
        incus.counters["web-1"] = { cpu: 30, bytes: 1_000_000 };
        await minutes(21, 35);
        expect(statusOf("web-1")).toBe("Running");
        await minutes(36, 36);
        expect(statusOf("web-1")).toBe("Frozen");
    });

    it("does not take a time Polaris was not looking for a time without use", async () => {
        row();
        await minutes(0, 2);
        await pauseUnused(at(300));
        expect(statusOf("web-1")).toBe("Running");
    });

    it("leaves one brought back on the hypervisor itself running", async () => {
        row({ read_at: at(-1)(), cpu_seconds: 0, network_bytes: 0, active_at: at(-60)(), paused_at: at(-1)() });
        await minutes(0, 0);
        expect(statusOf("web-1")).toBe("Running");
    });

    it("forgets a machine that is no longer there, and nothing when the hypervisor does not answer", async () => {
        row();
        incus.instances = [];
        await pauseUnused(at(0));
        expect(kept.idle.size).toBe(0);
        row();
        kept.connections[0]!.server_fingerprint = "0".repeat(64);
        await pauseUnused(at(1));
        expect(kept.idle.size).toBe(1);
    });
});

describe("the tools for agents", () => {
    const context = { userId: USER };

    it("create with the image's own sizes, run, and answer a refusal in words", async () => {
        const made = await vmMcpTools.virtual_machines_create!({ connectionId: CONNECTION, name: "box", image: "alpine-3.22" }, context);
        expect(made).toEqual({ output: { name: "box" } });
        const body = JSON.parse(incus.seen.find((one) => one.method === "POST" && one.path === "/1.0/instances")!.body.toString());
        expect(body).toMatchObject({ type: "container", config: { "limits.cpu": "1", "limits.memory": "512MiB" } });
        incus.command = { code: 1, stdout: "", stderr: "no" };
        expect(await vmMcpTools.virtual_machines_run!({ ...target, command: "false" }, context)).toEqual({ output: { exitCode: 1, stdout: "", stderr: "no", truncated: false } });
        expect(await vmMcpTools.virtual_machines_read_file!({ ...target, path: "/nope" }, context)).toEqual({ refused: "errors.noFile" });
        expect(await vmMcpTools.virtual_machines_read_file!({ ...target, path: "/etc/../root" }, context)).toEqual({ refused: "errors.checkInput" });
        expect(await vmMcpTools.virtual_machines_delete!({ ...target, name: "gone" }, context)).toEqual({ refused: "engine.notFound" });
    });

    it("write text as it was given", async () => {
        await vmMcpTools.virtual_machines_write_file!({ ...target, path: "/tmp/note", content: "año\n" }, context);
        expect(incus.files["/tmp/note"]).toBe("año\n");
    });
});

/**
 * The Incus engine against the API stand-in (`incus-standin.ts`): a real TLS
 * session with Polaris's client certificate and the server's pinned, every
 * request shape the app sends, and the operation wait. No real Incus ran here.
 */

import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PNG, startIncusStandIn, type StandIn } from "./incus-standin";
import { EngineError } from "../../../virtual-machines/src/lib/engine/types";
import { createClientIdentity } from "../../../virtual-machines/src/lib/engine/x509";
import { IncusEngine, instanceBody, memoryMiB } from "../../../virtual-machines/src/lib/engine/incus";

let incus: StandIn;
const polaris = createClientIdentity("polaris");

function engine(fingerprint: string | null = incus.identity.fingerprint, project = "default") {
    return new IncusEngine({
        connect: () =>
            new Promise((resolve, reject) => {
                const socket = connect({ host: "127.0.0.1", port: incus.port });
                socket.once("connect", () => resolve(socket));
                socket.once("error", reject);
            }),
        identity: { certificatePem: polaris.certificatePem, keyPem: polaris.keyPem, serverFingerprint: fingerprint },
        project,
        pool: "default",
        waitSeconds: 5
    });
}

beforeEach(async () => {
    incus = await startIncusStandIn();
});

afterEach(async () => {
    await incus.close();
});

describe("trust", () => {
    it("is untrusted until a trust token made on the server is presented", async () => {
        const vm = engine();
        expect((await vm.probe()).trusted).toBe(false);
        await expect(vm.listInstances()).rejects.toMatchObject({ code: "untrusted" });
        incus.token = "dG9rZW4tZm9yLXBvbGFyaXM=";
        await vm.trustWithToken(incus.token, "polaris-test");
        expect(incus.trusted.has(polaris.fingerprint)).toBe(true);
        expect(await vm.probe()).toEqual({ trusted: true, version: "6.0" });
        const asked = incus.seen.find((one) => one.path === "/1.0/certificates");
        expect(JSON.parse(asked!.body.toString())).toEqual({ type: "client", name: "polaris-test", trust_token: incus.token });
    });

    it("refuses a wrong token", async () => {
        incus.token = "the-real-one-the-real-one";
        await expect(engine().trustWithToken("a-different-token-entirely", "x")).rejects.toMatchObject({ code: "untrusted" });
    });

    it("stops before sending anything to a server with another certificate", async () => {
        const vm = engine("0".repeat(64));
        const error = await vm.probe().catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(EngineError);
        expect((error as EngineError).code).toBe("pinMismatch");
        expect(incus.seen).toHaveLength(0);
    });
});

describe("machines", () => {
    beforeEach(() => {
        incus.trusted.add(polaris.fingerprint);
    });

    it("lists instances with their size read from config", async () => {
        incus.instances = [
            { name: "web-1", type: "virtual-machine", status: "Running", description: "", created_at: "2026-12-01T00:00:00Z", config: { "limits.cpu": "2", "limits.memory": "2GiB", "image.description": "Ubuntu noble" }, snapshots: [{}, {}] },
            { name: "db", type: "container", status: "Stopped", config: {} }
        ];
        const list = await engine(incus.identity.fingerprint, "lab").listInstances();
        expect(list[0]).toMatchObject({ name: "web-1", kind: "virtual-machine", running: true, cpus: 2, memoryMiB: 2048, image: "Ubuntu noble", snapshots: 2 });
        expect(list[1]).toMatchObject({ name: "db", kind: "container", running: false, cpus: null, memoryMiB: null, snapshots: 0 });
        const seen = incus.seen.at(-1)!;
        expect(seen.query.get("recursion")).toBe("1");
        expect(seen.query.get("project")).toBe("lab");
    });

    it("creates from an image and waits for the operation", async () => {
        await engine().createInstance({ name: "web-2", kind: "virtual-machine", source: { kind: "image", alias: "ubuntu/noble" }, cpus: 2, memoryMiB: 2048, diskGiB: 20, start: true });
        const post = incus.seen.find((one) => one.method === "POST" && one.path === "/1.0/instances")!;
        expect(JSON.parse(post.body.toString())).toEqual({
            name: "web-2",
            type: "virtual-machine",
            source: { type: "image", mode: "pull", server: "https://images.linuxcontainers.org", protocol: "simplestreams", alias: "ubuntu/noble" },
            config: { "limits.cpu": "2", "limits.memory": "2048MiB", "migration.stateful": "true" },
            devices: { root: { type: "disk", path: "/", pool: "default", size: "20GiB" } },
            start: true
        });
        expect(incus.seen.at(-1)!.path).toMatch(/^\/1\.0\/operations\/.+\/wait$/);
    });

    it("reports a failed operation as a refusal", async () => {
        incus.failNextOperation = true;
        await expect(engine().deleteInstance("web-1")).rejects.toMatchObject({ code: "refused" });
    });

    it("powers, snapshots, restores and deletes with the bodies Incus takes", async () => {
        const vm = engine();
        await vm.power("web-1", "stop", true);
        await vm.createSnapshot("web-1", "before");
        await vm.restoreSnapshot("web-1", "snap0");
        await vm.deleteSnapshot("web-1", "snap0");
        await vm.deleteInstance("web-1");
        const writes = incus.seen.filter((one) => one.method !== "GET").map((one) => [one.method, one.path, one.body.toString()]);
        expect(writes).toEqual([
            ["PUT", "/1.0/instances/web-1/state", JSON.stringify({ action: "stop", timeout: 60, force: true })],
            ["POST", "/1.0/instances/web-1/snapshots", JSON.stringify({ name: "before", stateful: false })],
            ["PUT", "/1.0/instances/web-1", JSON.stringify({ restore: "snap0" })],
            ["DELETE", "/1.0/instances/web-1/snapshots/snap0", ""],
            ["DELETE", "/1.0/instances/web-1", ""]
        ]);
    });

    it("reads usage, snapshots, the console log and the screen", async () => {
        const vm = engine();
        expect(await vm.usage("web-1")).toEqual({
            cpuSeconds: 5,
            memoryBytes: 1024,
            memoryTotalBytes: 4096,
            diskBytes: 2048,
            diskTotalBytes: 8192,
            processes: 12,
            networkBytes: 1000,
            addresses: ["10.0.0.5"]
        });
        expect(await vm.listSnapshots("web-1")).toEqual([{ name: "snap0", createdAt: "2026-12-01T00:00:00Z", stateful: false }]);
        expect(await vm.consoleLog("web-1")).toBe("booting...\nlogin:");
        expect(Buffer.from((await vm.screen("web-1"))!)).toEqual(PNG);
        await expect(vm.usage("gone")).rejects.toMatchObject({ code: "notFound" });
    });

    it("reads the disk's size and the snapshot schedule, whoever wrote it", async () => {
        incus.instances = [
            { name: "a", status: "Frozen", config: { "snapshots.schedule": "@daily", "snapshots.expiry": "7d" }, devices: { root: { type: "disk", path: "/", size: "20GiB" } } },
            { name: "b", status: "Running", config: { "snapshots.schedule": "0 6 * * *" } }
        ];
        const [a, b] = await engine().listInstances();
        expect(a).toMatchObject({ running: false, diskGiB: 20, schedule: { every: "daily", keepDays: 7 } });
        expect(b).toMatchObject({ diskGiB: null, schedule: { every: "other", keepDays: null } });
    });

    it("pauses, resumes, copies, resizes and schedules with the bodies Incus takes", async () => {
        incus.instances = [{ name: "vm", status: "Running", config: {}, devices: { root: { type: "disk", path: "/", pool: "fast", size: "20GiB" } } }];
        const vm = engine();
        await vm.power("vm", "pause", false);
        await vm.power("vm", "resume", false);
        await vm.copyInstance({ from: "vm", snapshot: "snap0", to: "vm-2", start: true });
        await vm.resize("vm", { cpus: 4, memoryMiB: 4096, diskGiB: 40 });
        await vm.setSchedule("vm", { every: "weekly", keepDays: 30 });
        await vm.setSchedule("vm", null);
        const writes = incus.seen.filter((one) => one.method !== "GET").map((one) => [one.method, one.path, JSON.parse(one.body.toString())]);
        expect(writes).toEqual([
            ["PUT", "/1.0/instances/vm/state", { action: "freeze", timeout: 60, force: false }],
            ["PUT", "/1.0/instances/vm/state", { action: "unfreeze", timeout: 60, force: false }],
            ["POST", "/1.0/instances", { name: "vm-2", source: { type: "copy", source: "vm/snap0", instance_only: true }, start: true }],
            [
                "PATCH",
                "/1.0/instances/vm",
                { config: { "limits.cpu": "4", "limits.memory": "4096MiB" }, devices: { root: { type: "disk", path: "/", pool: "fast", size: "40GiB" } } }
            ],
            ["PATCH", "/1.0/instances/vm", { config: { "snapshots.schedule": "@weekly", "snapshots.expiry": "30d" } }],
            ["PATCH", "/1.0/instances/vm", { config: { "snapshots.schedule": "", "snapshots.expiry": "" } }]
        ]);
    });

    it("runs a program, reads what it said and leaves nothing behind", async () => {
        incus.command = { code: 3, stdout: "hello\n", stderr: "careful\n" };
        const result = await engine().exec("web-1", { argv: ["sh", "-c", "echo hello; exit 3"] });
        expect(result).toEqual({ exitCode: 3, stdout: "hello\n", stderr: "careful\n", truncated: false });
        const asked = JSON.parse(incus.seen.find((one) => one.path.endsWith("/exec"))!.body.toString());
        expect(asked).toMatchObject({ command: ["sh", "-c", "echo hello; exit 3"], "record-output": true, "wait-for-websocket": false, interactive: false });
        expect(incus.seen.filter((one) => one.method === "DELETE" && one.path.includes("/logs/exec-output/"))).toHaveLength(2);
    });

    it("keeps only the end of a very long output", async () => {
        incus.command = { code: 0, stdout: `start${"x".repeat(300 * 1024)}end`, stderr: "" };
        const result = await engine().exec("web-1", { argv: ["true"] });
        expect(result.truncated).toBe(true);
        expect(result.stdout).toHaveLength(256 * 1024);
        expect(result.stdout.endsWith("end")).toBe(true);
    });

    it("lists folders, follows links, and writes and deletes files", async () => {
        incus.files = { "/etc": ["hostname"], "/etc/hostname": "web-1\n", "/link": { link: "/etc/hostname" }, "/loop": { link: "/loop" } };
        const vm = engine();
        expect(await vm.readPath("web-1", "/etc")).toEqual({ kind: "directory", entries: ["hostname"] });
        const linked = await vm.readPath("web-1", "/link");
        expect(linked.kind === "file" && Buffer.from(linked.content).toString()).toBe("web-1\n");
        await expect(vm.readPath("web-1", "/loop")).rejects.toMatchObject({ code: "refused" });
        await expect(vm.readPath("web-1", "/nothing")).rejects.toMatchObject({ code: "notFound" });
        await vm.writeFile("web-1", "/tmp/a b&c", Buffer.from("text"));
        expect(incus.files["/tmp/a b&c"]).toBe("text");
        const write = incus.seen.at(-1)!;
        expect(write.headers).toMatchObject({ "x-incus-type": "file", "x-incus-write": "overwrite", "content-length": "4" });
        await vm.writeFile("web-1", "/tmp/empty", new Uint8Array());
        expect(incus.files["/tmp/empty"]).toBe("");
        await vm.deleteFile("web-1", "/tmp/empty");
        expect(incus.files["/tmp/empty"]).toBeUndefined();
    });

    it("lists ISO volumes and pools, and streams an ISO in", async () => {
        const vm = engine();
        expect(await vm.listIsoVolumes()).toEqual([{ name: "win11", sizeBytes: 6_000_000_000 }]);
        expect(await vm.storagePools()).toEqual(["fast", "default"]);
        async function* iso() {
            yield new Uint8Array([1, 2, 3]);
            yield new Uint8Array([4, 5]);
        }
        await vm.importIso("win11-24h2", iso(), 5);
        const upload = incus.seen.find((one) => one.method === "POST" && one.path.endsWith("/volumes/custom"))!;
        expect(upload.headers["x-incus-type"]).toBe("iso");
        expect(upload.headers["x-incus-name"]).toBe("win11-24h2");
        expect(upload.headers["content-type"]).toBe("application/octet-stream");
        expect([...upload.body]).toEqual([1, 2, 3, 4, 5]);
    });
});

describe("instanceBody", () => {
    it("boots a Windows machine from the person's ISO with a TPM", () => {
        expect(instanceBody({ name: "win", kind: "virtual-machine", source: { kind: "iso", volume: "win11", tpm: true }, cpus: 4, memoryMiB: 8192, diskGiB: 64, start: true }, "default")).toEqual({
            name: "win",
            type: "virtual-machine",
            source: { type: "none" },
            config: { "limits.cpu": "4", "limits.memory": "8192MiB", "migration.stateful": "true" },
            devices: {
                root: { type: "disk", path: "/", pool: "default", size: "64GiB" },
                install: { type: "disk", pool: "default", source: "win11", "boot.priority": "10" },
                vtpm: { type: "tpm" }
            },
            start: true
        });
    });

    it("reads Incus memory sizes", () => {
        expect(memoryMiB("2GiB")).toBe(2048);
        expect(memoryMiB("512MiB")).toBe(512);
        expect(memoryMiB("1073741824")).toBe(1024);
        expect(memoryMiB("lots")).toBeNull();
    });
});

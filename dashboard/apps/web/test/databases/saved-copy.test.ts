/**
 * Copying a database somebody else runs, out and back in, in a container that
 * exists for that one job. What is pinned: it is opened as its owner, a tunnel is
 * served to that container alone, a certificate's name keeps being checked, the
 * container and the tunnel go whatever happens, two jobs on one connection take
 * turns, and nothing is written to a connection that may not be written to.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    findConnection: vi.fn(),
    addressOf: vi.fn(),
    versionAt: vi.fn(),
    openTunnel: vi.fn(),
    closeTunnel: vi.fn(),
    ports: {
        runIn: vi.fn(),
        inspect: vi.fn(),
        composeUp: vi.fn(),
        composeDown: vi.fn(),
        readFile: vi.fn(),
        writeFile: vi.fn(),
        dispose: vi.fn()
    }
}));

vi.mock("node:os", async (original) => ({
    ...(await original<typeof import("node:os")>()),
    networkInterfaces: () => ({
        eth0: [{ address: "172.18.0.4", netmask: "255.255.0.0", family: "IPv4", internal: false }]
    })
}));
vi.mock("@polaris/db", () => ({
    prisma: { dataConnection: { findFirst: mocks.findConnection } }
}));
vi.mock("@/lib/data/connections", () => ({
    addressOf: mocks.addressOf,
    DataConnectionError: class DataConnectionError extends Error {}
}));
vi.mock("@/lib/data/browser", () => ({ versionAt: mocks.versionAt }));
vi.mock("@/lib/data/tunnel", () => ({
    openTunnel: mocks.openTunnel,
    TunnelError: class TunnelError extends Error {}
}));
vi.mock("@/lib/deploy/runtime", () => ({ getPorts: async () => mocks.ports }));
vi.mock("@/lib/database-service", () => ({}));
vi.mock("@/lib/deploy-target-service", () => ({
    getOrCreateLocalTarget: async () => ({
        id: "t1",
        kind: "local",
        hostId: null,
        runtime: "compose",
        proxyNetwork: "polaris-proxy"
    })
}));

const { dumpSaved, restoreSaved } = await import("@/lib/database-ops/saved");

const CONNECTION = "44444444-4444-4444-8444-444444444444";
const COPY = "the whole copy";
const NO_TLS = { mode: "disable", ca: null, clientCert: null, clientKey: null, name: null };

function address(over: Record<string, unknown> = {}) {
    return {
        engine: "postgres",
        host: "203.0.113.9",
        port: 5432,
        database: "shop",
        username: "app",
        password: "hunter-two",
        tls: NO_TLS,
        readOnly: false,
        tunnel: null,
        ...over
    };
}

/** The commands run in the container, each as one line. */
const ran = () => mocks.ports.runIn.mock.calls.map(([, argv]) => (argv as string[]).join(" "));

beforeEach(() => {
    vi.clearAllMocks();
    mocks.findConnection.mockResolvedValue({ name: "Shop (prod)" });
    mocks.addressOf.mockResolvedValue(address());
    mocks.versionAt.mockResolvedValue("PostgreSQL 17.2 on x86_64");
    mocks.openTunnel.mockResolvedValue({
        host: "172.18.0.4",
        port: 40123,
        close: mocks.closeTunnel
    });
    mocks.ports.composeUp.mockResolvedValue(undefined);
    mocks.ports.composeDown.mockResolvedValue(undefined);
    mocks.ports.dispose.mockResolvedValue(undefined);
    mocks.ports.writeFile.mockImplementation(async (_c, _p, body: NodeJS.ReadableStream) => {
        for await (const _ of body);
    });
    mocks.ports.inspect.mockResolvedValue({
        NetworkSettings: { Networks: { p: { IPAddress: "172.18.0.9", IPPrefixLen: 16 } } }
    });
    mocks.ports.readFile.mockImplementation(async () => new Blob([COPY]).stream());
    mocks.ports.runIn.mockImplementation(async (_c: string, argv: string[]) => ({
        code: 0,
        output: argv.join(" ").includes("wc -c") ? String(COPY.length) : ""
    }));
});

describe("copying one out", () => {
    it("runs the server's own release of the tools, and hands back the whole file", async () => {
        const artifact = await dumpSaved("user-1", CONNECTION);
        expect(await readFile(artifact.path, "utf8")).toBe(COPY);
        expect(artifact.fileName).toMatch(/^Shop-prod-.*\.sql\.gz$/);
        expect(artifact.metadata).toMatchObject({ engine: "postgres", version: "17", database: "shop" });

        const spec = mocks.ports.composeUp.mock.calls[0]![0];
        expect(spec.services[0]).toMatchObject({
            image: "postgres:17",
            entrypoint: ["sleep"],
            networks: ["polaris-proxy"],
            ports: [],
            env: {}
        });
        // As the person whose connection it is, and not as a use of it.
        expect(mocks.addressOf).toHaveBeenCalledWith("user-1", CONNECTION, false);
        expect(ran().some((line) => line.includes("pg_dump") && line.includes("203.0.113.9"))).toBe(true);
        expect(mocks.ports.composeDown).toHaveBeenLastCalledWith(spec.project);
        await artifact.cleanup();
        expect(existsSync(artifact.path)).toBe(false);
    });

    it("serves the SSH tunnel to that container alone, and closes it", async () => {
        const via = { target: { host: "bastion.example.test" }, jump: null, label: "bastion" };
        mocks.addressOf.mockResolvedValue(address({ host: "127.0.0.1", tunnel: via }));
        await (await dumpSaved("user-1", CONNECTION)).cleanup();
        expect(mocks.openTunnel).toHaveBeenCalledWith(via, "127.0.0.1", 5432, undefined, {
            bindHost: "172.18.0.4",
            allowFrom: "172.18.0.9"
        });
        const dump = ran().find((line) => line.includes("pg_dump"))!;
        expect(dump).toContain("172.18.0.4");
        expect(dump).toContain("40123");
        expect(mocks.closeTunnel).toHaveBeenCalledTimes(1);
    });

    it("keeps checking the certificate against its name through a tunnel", async () => {
        mocks.addressOf.mockResolvedValue(
            address({
                host: "10.0.0.5",
                tunnel: { target: {}, jump: null, label: "bastion" },
                tls: { ...NO_TLS, mode: "verify-full", name: "db.example.test" }
            })
        );
        await (await dumpSaved("user-1", CONNECTION)).cleanup();
        expect(
            ran().some((l) => l.includes("/etc/hosts") && l.endsWith("172.18.0.4 db.example.test"))
        ).toBe(true);
        const dump = ran().find((line) => line.includes("pg_dump"))!;
        expect(dump).toContain("PGSSLMODE=verify-full");
        expect(dump).toContain("PGSSLROOTCERT=/tmp/polaris/ca.pem");
        expect(dump).toContain("db.example.test 40123");
    });

    it("leaves nothing behind when it fails, and never says the password", async () => {
        mocks.ports.runIn.mockImplementation(async (_c: string, argv: string[]) =>
            argv.join(" ").includes("pg_dump")
                ? { code: 1, output: "FATAL: password hunter-two refused" }
                : { code: 0, output: "0" }
        );
        const failed = await dumpSaved("user-1", CONNECTION).catch((error: Error) => error.message);
        expect(failed).toContain("FATAL");
        expect(failed).not.toContain("hunter-two");
        expect(mocks.ports.composeDown).toHaveBeenCalledTimes(2);
        expect(mocks.ports.dispose).toHaveBeenCalled();
    });

    it("refuses a copy that did not arrive whole", async () => {
        mocks.ports.runIn.mockResolvedValue({ code: 0, output: "999" });
        await expect(dumpSaved("user-1", CONNECTION)).rejects.toThrow(/did not arrive whole/);
    });

    it("is refused for somebody else's connection before anything starts", async () => {
        mocks.findConnection.mockResolvedValue(null);
        await expect(dumpSaved("user-2", CONNECTION)).rejects.toThrow(/not there any more/);
        expect(mocks.ports.composeUp).not.toHaveBeenCalled();
    });

    it("hides what an unexpected failure says", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        mocks.addressOf.mockRejectedValue(new Error("connect ECONNREFUSED 10.1.2.3"));
        const said = await dumpSaved("user-1", CONNECTION).catch((error: Error) => error.message);
        expect(said).toBe("Shop (prod) could not be opened.");
    });

    it("takes turns with another copy of the same connection", async () => {
        let inside = 0;
        let most = 0;
        mocks.ports.composeUp.mockImplementation(async () => {
            inside += 1;
            most = Math.max(most, inside);
            await new Promise((resolve) => setTimeout(resolve, 20));
        });
        mocks.ports.dispose.mockImplementation(async () => {
            inside -= 1;
        });
        const both = await Promise.all([
            dumpSaved("user-1", CONNECTION),
            dumpSaved("user-1", CONNECTION)
        ]);
        expect(most).toBe(1);
        for (const one of both) await one.cleanup();
    });
});

describe("putting one back", () => {
    async function copy(over: Record<string, unknown> = {}) {
        const path = join(await mkdtemp(join(tmpdir(), "saved-copy-")), "copy");
        await writeFile(path, COPY);
        return { path, engine: "postgres", version: "17", database: "shop", ...over };
    }

    it("loads it into the database and clears up", async () => {
        await restoreSaved("user-1", CONNECTION, await copy());
        expect(ran().some((line) => line.includes("psql") && line.includes("BEGIN;"))).toBe(true);
        expect(mocks.ports.composeDown).toHaveBeenCalledTimes(2);
    });

    it.each([
        ["a read-only connection", { readOnly: true }, {}, "PostgreSQL 17.2", /is read-only/],
        ["another engine", {}, { engine: "mysql" }, "PostgreSQL 17.2", /different engine/],
        ["an older server", {}, { version: "17" }, "PostgreSQL 15.4", /Upgrade it first/],
        ["a Redis somebody else runs", { engine: "redis" }, { engine: "redis" }, "Redis 7.2", /one Polaris runs/]
    ])("refuses %s before anything is touched", async (_name, over, from, said, why) => {
        mocks.addressOf.mockResolvedValue(address(over));
        mocks.versionAt.mockResolvedValue(said);
        await expect(restoreSaved("user-1", CONNECTION, await copy(from))).rejects.toThrow(why);
        expect(mocks.ports.composeUp).not.toHaveBeenCalled();
    });
});

/**
 * Following a server that moved: the pass keeps the "not reachable since" clock,
 * looks only for servers that stayed silent at a leased address, follows one
 * found by its host key, and tells the owner.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; ownerId: string; name: string; address: string; port: number; offlineSince: Date | null };

let rows: Row[] = [];
let answering = new Set<string>();
const noteProbe = vi.fn(async () => null);
const findLocalPath = vi.fn(async () => ({ kind: "found", address: "192.168.1.60", moved: true }));
const adoptLocalPath = vi.fn(async () => ({}));
const notify = vi.fn(async () => ({}));
const recordAudit = vi.fn(async () => undefined);

vi.mock("@polaris/db", () => ({ prisma: { host: { findMany: async () => rows } } }));
vi.mock("@/lib/server-status", () => ({
    noteProbe,
    probeTcp: async (address: string) => ({ latencyMs: 1, detail: answering.has(address) ? null : "no" })
}));
vi.mock("@/lib/server-local-path", () => ({ findLocalPath, adoptLocalPath }));
vi.mock("@/lib/audit-service", () => ({ recordAudit }));
vi.mock("@/lib/server-notes-service", () => ({ recordServerEvent: async () => undefined }));
vi.mock("@/lib/notifications/dispatch", () => ({ notify }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));

const host = (over: Partial<Row>): Row => ({
    id: "h",
    ownerId: "u1",
    name: "box",
    address: "192.168.1.20",
    port: 22,
    offlineSince: new Date(Date.now() - 10 * 60_000),
    ...over
});

beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    answering = new Set();
});

const load = () => import("../../src/lib/server-follow");

describe("following a moved server", () => {
    it("follows one found elsewhere, audits it and tells its owner", async () => {
        rows = [host({})];
        await (await load()).followMovedServers();
        expect(adoptLocalPath).toHaveBeenCalledWith("h", "u1", "192.168.1.60");
        expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "server.address.recovered" }));
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1", event: "server.moved" }));
    });

    it("clears the clock of one that answers and does not look for it", async () => {
        rows = [host({})];
        answering = new Set(["192.168.1.20"]);
        await (await load()).followMovedServers();
        expect(noteProbe).toHaveBeenCalledWith(rows[0], true);
        expect(findLocalPath).not.toHaveBeenCalled();
    });

    it("waits out a reboot, and leaves a server recorded by name alone", async () => {
        rows = [host({ offlineSince: null }), host({ id: "n", address: "box.example.com" })];
        await (await load()).followMovedServers();
        expect(findLocalPath).not.toHaveBeenCalled();
        expect(noteProbe).toHaveBeenCalledTimes(1);
    });

    it("does not sweep the network again at once for one it did not find", async () => {
        rows = [host({})];
        findLocalPath.mockResolvedValueOnce({ kind: "unreachable" } as never);
        const { followMovedServers } = await load();
        await followMovedServers();
        await followMovedServers();
        expect(findLocalPath).toHaveBeenCalledTimes(1);
        expect(adoptLocalPath).not.toHaveBeenCalled();
    });

    it("tells a lease from a name or a public address", async () => {
        const { isLeasedAddress } = await load();
        for (const address of ["10.0.0.5", "172.16.4.2", "172.31.0.1", "192.168.1.9", "169.254.3.3"]) {
            expect(isLeasedAddress(address)).toBe(true);
        }
        for (const address of ["8.8.8.8", "172.32.0.1", "nas.local", "10.example.com", "100.64.0.1"]) {
            expect(isLeasedAddress(address)).toBe(false);
        }
    });
});

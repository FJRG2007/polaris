/**
 * A service on a server out on the internet never gets its files from storage in
 * somebody's home: it would stop with that home's power or line.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const id = "00000000-0000-4000-8000-000000000001";
let server: string | null = null;
let share = "192.168.1.20";
const create = vi.fn();

vi.mock("@polaris/db", () => ({
    prisma: {
        application: {
            findFirst: async () => ({
                id,
                targetId: id,
                slug: "shop",
                target: { hostId: server ? id : null, host: server ? { address: server } : null },
                environment: { project: { slug: "store" } }
            })
        },
        storageConnection: {
            findFirst: async () => ({
                id,
                kind: "smb",
                status: "active",
                config: JSON.stringify({ kind: "smb", host: share, share: "files" })
            })
        },
        envVar: { findFirst: async () => null },
        // Stops right after the check, where the rest needs the share itself.
        volume: { findFirst: async () => ({ id }), create }
    }
}));

const { createVolume } = await import("@/lib/deploy-volume-service");

const add = () =>
    createVolume(id, { applicationId: id, name: "files", mountPath: "/files", kind: "nas", connectionId: id });

beforeEach(() => {
    create.mockClear();
    server = null;
    share = "192.168.1.20";
});

describe("a volume on a network share", () => {
    it("is refused on a server outside that network", async () => {
        server = "203.0.114.10";
        await expect(add()).rejects.toThrow("outside the network that storage is in");
    });

    it("is allowed on this machine, on one in the same network, and on storage anybody reaches", async () => {
        await expect(add()).rejects.toThrow("already mounted at that path");
        server = "192.168.1.30";
        await expect(add()).rejects.toThrow("already mounted at that path");
        server = "203.0.114.10";
        share = "files.example.com";
        await expect(add()).rejects.toThrow("already mounted at that path");
    });
});

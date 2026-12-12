/**
 * A NAS share already listed as a location is refused on the server, however the
 * host or share name is spelled, and the list carries the key the Add dialog
 * compares a typed share against.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { storageConnection } = vi.hoisted(() => ({ storageConnection: { findMany: vi.fn() } }));

vi.mock("@polaris/db", () => ({ prisma: { storageConnection } }));

const { locationKeyOf, locationWithKey } = await import("@/lib/storage-moves/service");
const { locationKey } = await import("@/lib/storage-moves/location-input");
const { LISTED_SCAN_LIMIT } = await import("@/lib/list-entry");

beforeEach(() => vi.clearAllMocks());

describe("NAS locations", () => {
    it("reads the key of every share kind it can mount", () => {
        expect(
            locationKeyOf(JSON.stringify({ kind: "smb", host: "NAS.local", share: "Media" }))
        ).toBe(locationKey("smb", "nas.local", "media"));
        expect(
            locationKeyOf(
                JSON.stringify({ kind: "nfs", host: "nas.local", exportPath: "/volume1/data" })
            )
        ).toBe(locationKey("nfs", "nas.local", "/volume1/data/"));
        expect(
            locationKeyOf(
                JSON.stringify({ kind: "unifi-unas", host: "unas.local", smbShare: "Backups" })
            )
        ).toBe(locationKey("smb", "unas.local", "backups"));
        expect(locationKeyOf("not json")).toBeNull();
    });

    it("names the listed share a new one repeats", async () => {
        storageConnection.findMany.mockResolvedValue([
            {
                name: "Media",
                config: JSON.stringify({ kind: "smb", host: "nas.local", share: "media" })
            }
        ]);
        expect(await locationWithKey(locationKey("smb", "NAS.LOCAL", "Media"))).toBe("Media");
        expect(await locationWithKey(locationKey("smb", "nas.local", "photos"))).toBeNull();
        expect(storageConnection.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ orderBy: { createdAt: "desc" }, take: LISTED_SCAN_LIMIT })
        );
    });
});

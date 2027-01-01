import { beforeEach, describe, expect, it, vi } from "vitest";

const listTargets = vi.fn();
vi.mock("@/lib/polar/local-models/targets", () => ({ listTargets }));
vi.mock("@polaris/db", () => ({ prisma: {} }));

const { placeOfUser } = await import("@/lib/marketplace/place-search");

const MINE = "11111111-1111-4111-8111-111111111111";
const THEIRS = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
    listTargets.mockResolvedValue([
        { kind: "computer", id: MINE, hardware: { ramBytes: 1 }, kvCacheType: "f16" }
    ]);
});

describe("placeOfUser", () => {
    it("reads only a machine on the person's own list", async () => {
        const user = { id: "user-1" };
        expect(await placeOfUser(user, { kind: "computer", id: MINE })).not.toBeNull();
        expect(await placeOfUser(user, { kind: "computer", id: THEIRS })).toBeNull();
        expect(listTargets).toHaveBeenCalledWith(user, true);
    });
});

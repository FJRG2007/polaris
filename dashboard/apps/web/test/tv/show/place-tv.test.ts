import { beforeEach, describe, expect, it, vi } from "vitest";

const televisions = vi.fn();
const tvs = vi.fn();
vi.mock("@/lib/app-extensions/registry", () => ({ appTelevisions: televisions }));
vi.mock("@/lib/tv/update-requests", () => ({ listTvs: tvs }));

const { polarisTvOf } = await import("@/lib/tv/show/place-tv");
const lan = await import("@/lib/tv/lan-addresses");

const user = { id: "user-1" } as Parameters<typeof polarisTvOf>[0];
const placeTv = (id: string, address: string | null) => ({ id, name: `TV ${id}`, address });
const ownTv = (id: string, address: string | null) => ({ id, name: `Polaris ${id}`, address });

describe("the Polaris TV behind a television of Places", () => {
    beforeEach(() => {
        televisions.mockReset();
        tvs.mockReset();
        lan.forgetLanAddresses();
    });

    it("is the TV that says it has the television's address, when it calls from the router's", async () => {
        televisions.mockResolvedValue([placeTv("dev-1", "192.168.1.20")]);
        tvs.mockResolvedValue([ownTv("key-a", "203.0.113.7"), ownTv("key-b", "203.0.113.7")]);
        lan.noteLanAddresses("key-b", ["192.168.1.20"]);
        expect(await polarisTvOf(user, "dev-1")).toEqual({ keyId: "key-b", name: "Polaris key-b" });
    });

    it("is the account's TV that last called from the address the television is reached at", async () => {
        televisions.mockResolvedValue([placeTv("dev-1", "192.168.1.20"), placeTv("dev-2", "192.168.1.30")]);
        tvs.mockResolvedValue([ownTv("key-a", "::ffff:192.168.1.30"), ownTv("key-b", "192.168.1.20")]);
        expect(await polarisTvOf(user, "dev-2")).toEqual({ keyId: "key-a", name: "Polaris key-a" });
        expect(tvs).toHaveBeenCalledWith("user-1");
    });

    it("is nobody's when the television has no address this account may see", async () => {
        televisions.mockResolvedValue([placeTv("dev-1", null)]);
        tvs.mockResolvedValue([ownTv("key-a", null)]);
        expect(await polarisTvOf(user, "dev-1")).toBeNull();
    });

    it("is nobody's for a television this account cannot see, or that no TV of its own calls from", async () => {
        televisions.mockResolvedValue([placeTv("dev-1", "192.168.1.20")]);
        tvs.mockResolvedValue([ownTv("key-a", "192.168.1.99")]);
        expect(await polarisTvOf(user, "dev-1")).toBeNull();
        expect(await polarisTvOf(user, "dev-9")).toBeNull();
    });
});

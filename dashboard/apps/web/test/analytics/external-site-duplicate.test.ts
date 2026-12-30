/**
 * Adding an external site, or changing its address, takes a per-owner lock and
 * checks the hostname inside the same transaction, so two sent at once cannot
 * both get through.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, $transaction } = vi.hoisted(() => {
    const tx = {
        $executeRaw: vi.fn(async () => 0),
        analyticsSite: {
            count: vi.fn(),
            findMany: vi.fn(),
            findUnique: vi.fn(),
            create: vi.fn(),
            update: vi.fn()
        }
    };
    return { tx, $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)) };
});

vi.mock("@polaris/db", () => ({ prisma: { $transaction, analyticsSite: tx.analyticsSite } }));

vi.mock("@polaris/auth", () => ({ quotasFor: async () => new Map() }));

const { createExternalSite, updateExternalSite, EXTERNAL_SITE_CAP } =
    await import("@/lib/analytics-service");

const OWNER = "00000000-0000-4000-8000-0000000000aa";

beforeEach(() => {
    vi.clearAllMocks();
    tx.analyticsSite.count.mockResolvedValue(1);
    tx.analyticsSite.findMany.mockResolvedValue([
        {
            scopeId: `${OWNER}:aaaaaaaaaaaa`,
            name: "Shop",
            hostnames: JSON.stringify(["shop.example.test"])
        }
    ]);
    tx.analyticsSite.create.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
            id: "fixture-site",
            excludedPaths: "[]",
            ignoredIps: "[]",
            ...data
        })
    );
});

describe("createExternalSite", () => {
    it("locks the owner's adds with a bound parameter before checking, then refuses a hostname already measured", async () => {
        expect(await createExternalSite(OWNER, "Shop again", "Shop.Example.test")).toEqual({
            refused: "taken",
            name: "Shop"
        });
        const [sql, ...values] = tx.$executeRaw.mock.calls[0] as unknown as [
            TemplateStringsArray,
            ...unknown[]
        ];
        expect(sql.join("?")).toBe("SELECT pg_advisory_xact_lock(hashtext(?))");
        expect(values).toEqual([`polaris.analytics.external-site:${OWNER}`]);
        expect(tx.$executeRaw.mock.invocationCallOrder[0]!).toBeLessThan(
            tx.analyticsSite.findMany.mock.invocationCallOrder[0]!
        );
        expect(tx.analyticsSite.create).not.toHaveBeenCalled();
    });

    it("creates a new hostname inside the same transaction, and keeps the cap", async () => {
        const created = await createExternalSite(OWNER, "Blog", "blog.example.test");
        expect("site" in created && created.site.hostnames).toEqual(["blog.example.test"]);
        tx.analyticsSite.count.mockResolvedValue(EXTERNAL_SITE_CAP);
        expect(await createExternalSite(OWNER, "One more", "more.example.test")).toEqual({
            refused: "tooMany"
        });
    });

    it("moves a site onto another's address only after the same lock, and lets it keep its own", async () => {
        expect(
            await updateExternalSite(
                "fixture-other",
                "Other",
                "shop.example.test",
                `${OWNER}:bbbbbbbbbbbb`
            )
        ).toBe("Shop");
        expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
        expect(tx.analyticsSite.update).not.toHaveBeenCalled();
        expect(
            await updateExternalSite(
                "fixture-shop",
                "Shop",
                "shop.example.test",
                `${OWNER}:aaaaaaaaaaaa`
            )
        ).toBeNull();
        expect(tx.analyticsSite.update).toHaveBeenCalledTimes(1);
    });

    it("saves a site that keeps its own address, even when an older site measures it too", async () => {
        tx.analyticsSite.findUnique.mockResolvedValueOnce({
            hostnames: JSON.stringify(["shop.example.test"])
        });
        expect(
            await updateExternalSite(
                "fixture-copy",
                "Shop copy",
                "Shop.example.test",
                `${OWNER}:cccccccccccc`
            )
        ).toBeNull();
        expect(tx.analyticsSite.findMany).not.toHaveBeenCalled();
        expect(tx.analyticsSite.update).toHaveBeenCalledTimes(1);
    });
});

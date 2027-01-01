/** The history of wildcard certificates: written as it goes, and never in the way. */

import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], down: false }));

vi.mock("@polaris/db", () => ({
    prisma: {
        certificateOrder: {
            deleteMany: async () => {
                if (state.down) throw new Error("no database");
                return { count: 0 };
            },
            create: async ({ data }: { data: Record<string, unknown> }) => {
                if (state.down) throw new Error("no database");
                const row = {
                    id: "o1",
                    status: "running",
                    steps: "[]",
                    detail: null,
                    expiresAt: null,
                    finishedAt: null,
                    startedAt: new Date("2026-12-31T00:00:00Z"),
                    ...data
                };
                state.rows.push(row);
                return row;
            },
            update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(state.rows[0]!, data),
            findMany: async () => state.rows
        }
    }
}));

const { listCertificateOrders, recordedOrder } = await import("@/lib/tls/certificate-orders");
const page = { cursor: null, query: "", limit: 30 };
const minutes = (count: number) => new Date("2026-12-31T00:00:00Z").getTime() + count * 60_000;

beforeEach(() => {
    state.rows = [];
    state.down = false;
});

it("keeps every step and the reason of one that failed", async () => {
    await expect(
        recordedOrder("shop.test", async (onStep) => {
            onStep("asked");
            onStep("published", "_acme-challenge.shop.test");
            throw new Error("CAA record prevents issuance");
        })
    ).rejects.toThrow("CAA record");
    const [order] = (await listCertificateOrders(page)).items;
    expect(order).toMatchObject({ domain: "shop.test", status: "failed", detail: "CAA record prevents issuance" });
    expect(order!.steps.map((one) => [one.step, one.name])).toEqual([
        ["asked", null],
        ["published", "_acme-challenge.shop.test"]
    ]);
});

it("hands the certificate over even when the history cannot be saved", async () => {
    state.down = true;
    const given = { certificate: "pem", key: "key" };
    expect(await recordedOrder("shop.test", async () => given)).toBe(given);
});

it("does not call one a restart left halfway still running", async () => {
    void recordedOrder("shop.test", () => new Promise<never>(() => undefined));
    await vi.waitFor(() => expect(state.rows).toHaveLength(1));
    expect((await listCertificateOrders(page, minutes(5))).items[0]!.status).toBe("running");
    expect((await listCertificateOrders(page, minutes(90))).items[0]!.status).toBe("cut");
});

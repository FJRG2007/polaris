/** A change sent twice under one key is made once, and answered the same both times. */

import { beforeEach, expect, it, vi } from "vitest";

const rows = vi.hoisted(() => new Map<string, Record<string, unknown>>());

vi.mock("@/lib/tls/managed-certificates", () => ({
    sealText: (text: string) => text,
    openText: (text: string | null) => text
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        apiKeyRequest: {
            deleteMany: async () => ({ count: 0 }),
            createMany: async ({ data }: { data: { keyId: string; name: string }[] }) => {
                const row = data[0]!;
                const id = `${row.keyId}:${row.name}`;
                if (rows.has(id)) return { count: 0 };
                rows.set(id, { ...row, status: null, answer: null });
                return { count: 1 };
            },
            findUnique: async ({ where }: { where: { keyId_name: { keyId: string; name: string } } }) =>
                rows.get(`${where.keyId_name.keyId}:${where.keyId_name.name}`) ?? null,
            update: async ({ where, data }: { where: { keyId_name: { keyId: string; name: string } }; data: object }) =>
                Object.assign(rows.get(`${where.keyId_name.keyId}:${where.keyId_name.name}`)!, data),
            delete: async ({ where }: { where: { keyId_name: { keyId: string; name: string } } }) =>
                rows.delete(`${where.keyId_name.keyId}:${where.keyId_name.name}`)
        }
    }
}));

const { once } = await import("@/lib/deploy/api/once");
const ask = (key?: string, path = "deploy") =>
    new Request(`https://polaris.test/api/v1/deploy/services/a/${path}`, {
        method: "POST",
        headers: key ? { "idempotency-key": key } : {}
    });
const work = vi.fn(async () => Response.json({ deploymentId: "d1" }, { status: 202 }));

beforeEach(() => {
    rows.clear();
    work.mockClear();
});

it("answers the second one with what the first was told", async () => {
    await once("k", ask("one"), work);
    const again = await once("k", ask("one"), work);
    expect(work).toHaveBeenCalledOnce();
    expect(again.status).toBe(202);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(await again.json()).toEqual({ deploymentId: "d1" });
});

it("keeps one key's requests apart from another's, and runs every one without a key", async () => {
    await once("k", ask("one"), work);
    await once("other", ask("one"), work);
    await once("k", ask(), work);
    await once("k", ask(), work);
    expect(work).toHaveBeenCalledTimes(4);
});

it("refuses the same key for something else", async () => {
    await once("k", ask("one"), work);
    await expect(once("k", ask("one", "restart"), work)).rejects.toMatchObject({ status: 422 });
});

it("does not start a second one while the first is still going", async () => {
    let finish = (_: Response) => {};
    const first = once("k", ask("one"), () => new Promise((resolve) => (finish = resolve)));
    await vi.waitFor(() => expect(rows.size).toBe(1));
    await expect(once("k", ask("one"), work)).rejects.toMatchObject({ status: 409 });
    finish(new Response("ok"));
    await first;
    expect(work).not.toHaveBeenCalled();
});

it("lets a request that failed be sent again", async () => {
    await expect(once("k", ask("one"), () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect((await once("k", ask("one"), work)).status).toBe(202);
});

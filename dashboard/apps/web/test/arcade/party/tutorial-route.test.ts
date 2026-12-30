/** The route that remembers which tutorials an account has been offered. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ forbidden: false, limited: false, rows: new Set<string>() }));

vi.mock("@polaris/app-host", () => ({
    host: {
        apiSession: { apiUser: async () => ({ id: "user-1" }) },
        session: { sessionCan: async () => !state.forbidden },
        rateLimitService: { rateLimit: async () => ({ ok: !state.limited, retryAfterMs: 0 }) }
    }
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        setting: {
            findUnique: async ({ where }: { where: { key: string } }) =>
                state.rows.has(where.key) ? { key: where.key } : null,
            upsert: async ({ where }: { where: { key: string } }) => state.rows.add(where.key)
        }
    }
}));

import { GET, PUT } from "@polaris-app/arcade/src/routes/api/arcade/tutorials/route";

const URL_PATH = "http://localhost/api/arcade/tutorials";
const get = (kind: string) => GET(new Request(`${URL_PATH}?kind=${kind}`));
const put = (body: unknown) =>
    PUT(
        new Request(URL_PATH, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
        })
    );

beforeEach(() => {
    state.forbidden = false;
    state.limited = false;
    state.rows.clear();
});

describe("/api/arcade/tutorials", () => {
    it("remembers one game at a time", async () => {
        expect(await (await get("sea")).json()).toEqual({ seen: false });
        expect((await put({ kind: "sea" })).status).toBe(204);
        expect(await (await get("sea")).json()).toEqual({ seen: true });
        expect(await (await get("quiz")).json()).toEqual({ seen: false });
    });

    it("refuses an unknown game, a stranger and a flood", async () => {
        expect((await get("chess")).status).toBe(400);
        expect((await put({ kind: "sea", extra: 1 })).status).toBe(400);
        state.limited = true;
        expect((await put({ kind: "sea" })).status).toBe(429);
        state.forbidden = true;
        expect((await get("sea")).status).toBe(403);
        expect(state.rows.size).toBe(0);
    });
});

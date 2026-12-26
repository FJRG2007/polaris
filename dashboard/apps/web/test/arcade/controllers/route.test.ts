/** The controller settings route: who may, what is taken, how often. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ refused: false, forbidden: false, limited: false, rows: new Map<string, string>() }));

vi.mock("@polaris/app-host", () => ({
    host: {
        apiSession: {
            apiUser: async () =>
                state.refused ? new Response(null, { status: 401 }) : { id: "user-1" }
        },
        session: { sessionCan: async () => !state.forbidden },
        rateLimitService: { rateLimit: async () => ({ ok: !state.limited, retryAfterMs: 0 }) }
    }
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        setting: {
            findUnique: async ({ where }: { where: { key: string } }) => {
                const value = state.rows.get(where.key);
                return value === undefined ? null : { value };
            },
            upsert: async ({ where, create }: { where: { key: string }; create: { value: string } }) =>
                state.rows.set(where.key, create.value)
        }
    }
}));

import { GET, PUT } from "@polaris-app/arcade/src/routes/api/arcade/controllers/route";

const put = (body: unknown) =>
    PUT(
        new Request("http://localhost/api/arcade/controllers", {
            method: "PUT",
            body: JSON.stringify(body)
        })
    );

beforeEach(() => {
    state.refused = false;
    state.forbidden = false;
    state.limited = false;
    state.rows.clear();
});

describe("/api/arcade/controllers", () => {
    it("starts with the default mapping and gives back what was saved", async () => {
        expect(await (await GET()).json()).toEqual({ settings: { families: {} } });
        const settings = { families: { nintendo: { "0": 1, "1": 0 } } };
        expect((await put(settings)).status).toBe(200);
        expect(await (await GET()).json()).toEqual({ settings });
    });

    it.each([
        [{}],
        [{ families: { xbox: { "0": 17 } } }],
        [{ families: { xbox: { "40": 1 } } }],
        [{ families: { sega: {} } }],
        [{ families: {}, extra: true }]
    ])("refuses %j", async (body) => {
        expect((await put(body)).status).toBe(400);
        expect(state.rows.size).toBe(0);
    });

    it("reads an unreadable row as the default", async () => {
        state.rows.set("app-account:arcade-controllers:user-1", "not json");
        expect(await (await GET()).json()).toEqual({ settings: { families: {} } });
    });

    it("refuses a stranger and a flood", async () => {
        state.limited = true;
        expect((await put({ families: {} })).status).toBe(429);
        state.forbidden = true;
        expect((await GET()).status).toBe(403);
        state.refused = true;
        expect((await GET()).status).toBe(401);
    });
});

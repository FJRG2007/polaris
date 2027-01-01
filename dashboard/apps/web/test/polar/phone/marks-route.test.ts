/** Marks are read and written only as the signed-in person's own. */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    user: { id: "me", viewingAs: false as boolean },
    table: {
        findMany: vi.fn(async () => []),
        upsert: vi.fn(async () => ({})),
        deleteMany: vi.fn(async () => ({}))
    }
}));

vi.mock("@polaris/db", () => ({ prisma: { polarItemMark: state.table } }));
vi.mock("@/lib/polar/access", () => ({ polarCaller: async () => state.user }));

import { GET, PUT } from "@/app/api/polar/marks/route";

const put = (body: unknown) =>
    PUT(new Request("http://polaris.test/api/polar/marks", { method: "PUT", body: JSON.stringify(body) }));
const empty = { kind: "chat", id: "t1", unread: false, snoozedUntil: null, asideAt: null };

beforeEach(() => {
    state.user.viewingAs = false;
    Object.values(state.table).forEach((call) => call.mockClear());
});

describe("/api/polar/marks", () => {
    it("reads one person's, bounded", async () => {
        await GET();
        expect(state.table.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { userId: "me" }, take: 500 })
        );
    });

    it("writes under the caller and drops a mark that says nothing", async () => {
        const response = await put({ marks: [{ ...empty, id: "s1", kind: "session", unread: true }, empty] });
        expect(response.status).toBe(200);
        expect(state.table.upsert).toHaveBeenCalledWith(
            expect.objectContaining({ where: { userId_kind_itemId: { userId: "me", kind: "session", itemId: "s1" } } })
        );
        expect(state.table.deleteMany).toHaveBeenCalledWith({
            where: { userId: "me", OR: [{ kind: "chat", itemId: "t1" }] }
        });
    });

    it("refuses bad bodies and somebody viewing as another", async () => {
        expect((await put({ marks: [{ ...empty, kind: "nope" }] })).status).toBe(400);
        state.user.viewingAs = true;
        expect((await put({ marks: [empty] })).status).toBe(403);
        expect(state.table.upsert).not.toHaveBeenCalled();
    });
});

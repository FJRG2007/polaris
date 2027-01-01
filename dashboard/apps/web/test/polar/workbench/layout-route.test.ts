/** Storing the tabs: a save made from an old revision writes nothing and is
 *  answered with what is stored. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyLayout, openTab } from "@/lib/polar/workbench/layout";

interface Row {
    layout: unknown;
    revision: number;
}

const state = vi.hoisted(() => ({
    row: null as unknown,
    user: { id: "owner", viewingAs: null as string | null }
}));
const row = () => state.row as Row | null;

vi.mock("@/lib/polar/access", () => ({ polarCaller: async () => state.user }));
vi.mock("@polaris/db", () => ({
    prisma: {
        polarWorkbench: {
            updateMany: async ({
                where,
                data
            }: {
                where: { revision: number };
                data: { layout: unknown };
            }) => {
                if (row()?.revision !== where.revision) return { count: 0 };
                state.row = { layout: data.layout, revision: where.revision + 1 };
                return { count: 1 };
            },
            createMany: async ({ data }: { data: Row[] }) => {
                if (row()) return { count: 0 };
                state.row = { layout: data[0]!.layout, revision: data[0]!.revision };
                return { count: 1 };
            },
            findUniqueOrThrow: async () => row()
        }
    }
}));

const { PUT } = await import("@/app/api/polar/workbench/route");

const layout = (threadId: string) => openTab(emptyLayout(), { kind: "chat", threadId });
const put = async (body: unknown) => {
    const answer = await PUT(
        new Request("https://polaris.example/api/polar/workbench", {
            method: "PUT",
            body: JSON.stringify(body)
        })
    );
    return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
};

beforeEach(() => {
    state.row = null;
    state.user.viewingAs = null;
});

describe("storing the layout", () => {
    it("moves the revision with every save", async () => {
        expect(await put({ revision: 0, layout: layout("a") })).toEqual({
            status: 200,
            body: { revision: 1 }
        });
        expect(await put({ revision: 1, layout: layout("b") })).toEqual({
            status: 200,
            body: { revision: 2 }
        });
    });

    it("refuses an old revision with what is stored, and overwrites nothing", async () => {
        const stored = layout("theirs");
        state.row = { layout: stored, revision: 4 };
        const answer = await put({ revision: 3, layout: layout("mine") });
        expect(answer).toEqual({
            status: 409,
            body: { error: "stale", layout: stored, revision: 4 }
        });
        expect(row()).toEqual({ layout: stored, revision: 4 });
    });

    it("takes a save over a layout from before there were revisions", async () => {
        state.row = { layout: layout("old"), revision: 0 };
        expect((await put({ revision: 0, layout: layout("new") })).status).toBe(200);
    });

    it("refuses what is no layout, and somebody only looking", async () => {
        expect((await put({ layout: layout("a") })).status).toBe(400);
        expect((await put({ revision: -1, layout: layout("a") })).status).toBe(400);
        state.user.viewingAs = "admin";
        expect((await put({ revision: 0, layout: layout("a") })).status).toBe(403);
        expect(row()).toBeNull();
    });
});

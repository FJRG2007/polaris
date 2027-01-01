import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    chunks: [] as Record<string, unknown>[],
    source: {} as Record<string, unknown>,
    role: "owner" as string | null,
    openFails: ""
}));

const tables = vi.hoisted(() => ({
    polarKnowledge: { findUnique: async () => ({ ownerId: "ana", family: "f", refreshMinutes: 60 }) },
    polarKnowledgeSource: {
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
            Object.assign(state.source, data);
            return { count: 1 };
        }
    },
    polarKnowledgeChunk: {
        deleteMany: async () => {
            state.chunks = [];
            return { count: 0 };
        },
        createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
            state.chunks.push(...data.map((row, index) => ({ id: `${state.chunks.length}-${index}`, ...row })));
            return { count: data.length };
        },
        findMany: async () => state.chunks.filter((row) => row.embedding === null)
    }
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        ...tables,
        $transaction: async (work: unknown) =>
            typeof work === "function" ? work(tables) : Promise.all(work as Promise<unknown>[]),
        $queryRawUnsafe: async () => state.chunks.filter((row) => row.embedding !== null),
        $executeRawUnsafe: async (_sql: string, id: string, embedding: unknown, signs: unknown) => {
            Object.assign(state.chunks.find((row) => row.id === id)!, { embedding, signs });
            return 1;
        }
    }
}));
vi.mock("@/lib/polar/knowledge/access", () => ({ knowledgeRole: async () => state.role }));
vi.mock("@/lib/data/connections", () => ({
    openAddress: async () => {
        throw Object.assign(new Error(state.openFails), state.openFails === "gone" && { name: "ConnectionGone" });
    }
}));

const { readOne } = await import("@/lib/polar/knowledge/ingest");
const { readSource } = await import("@/lib/polar/knowledge/read");

const source = (body: string, extra: Record<string, unknown> = {}) =>
    ({
        id: "s1",
        knowledgeId: "k",
        addedById: "ana",
        kind: "text",
        label: "Notes",
        config: { text: body },
        content: null,
        mark: "",
        passages: 0,
        ...extra
    }) as never;

const embedded: string[] = [];
const deps = {
    read: readSource,
    embed: async (_owner: string, _family: string, texts: string[]) => {
        embedded.push(...texts);
        return texts.map(() => [1, -1]);
    }
};

beforeEach(() => {
    state.chunks = [];
    state.source = {};
    state.role = "owner";
    embedded.length = 0;
});

describe("reading a source", () => {
    it("reads again only what changed", async () => {
        await readOne(source("# One\n\nAlpha.\n\n# Two\n\nBeta."), deps);
        expect(embedded).toHaveLength(2);
        const mark = state.source.mark as string;

        await readOne(source("# One\n\nAlpha.\n\n# Two\n\nBeta.", { mark }), deps);
        expect(embedded).toHaveLength(2);

        await readOne(source("# One\n\nAlpha.\n\n# Two\n\nGamma.", { mark }), deps);
        expect(embedded).toHaveLength(3);
        expect(embedded[2]).toContain("Gamma.");
        expect(state.source.status).toBe("ready");
    });

    it("drops what was read once its person may no longer add it", async () => {
        await readOne(source("Alpha."), deps);
        state.role = "view";
        await readOne(source("Alpha."), deps);
        expect(state.chunks).toEqual([]);
        expect(state.source).toMatchObject({ status: "failed", error: "no_access" });
    });

    it("drops what was read of a database no longer shared with its person", async () => {
        await readOne(source("Alpha."), deps);
        state.openFails = "gone";
        const config = { connectionId: "c", tables: [], statement: "select 1" };
        await readOne(source("", { kind: "database", config }), deps);
        expect(state.chunks).toEqual([]);
        expect(state.source).toMatchObject({ status: "failed", error: "no_access" });
    });

    it("never lets a database's address out of a failure", async () => {
        state.openFails = "connect ECONNREFUSED db.internal.example:5432 password=fixture-secret";
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const config = { connectionId: "c", tables: [], statement: "select 1" };
        await readOne(source("", { kind: "database", config }), deps);
        expect(state.source).toMatchObject({ status: "failed", error: "db_unreachable" });
        const said = JSON.stringify([state.source, warn.mock.calls]);
        expect(said).not.toContain("db.internal.example");
        expect(said).not.toContain("fixture-secret");
        warn.mockRestore();
    });
});

/**
 * Tags are their starter's own: every read and write names `startedById`, a
 * change is a compare-and-set on the array it was read with, and a rename or a
 * delete across every session is one statement scoped to the person.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
    sessions: [] as { id: string; startedById: string; tags: string[] }[],
    raw: [] as { sql: string; values: unknown[] }[],
    /** Tags another tab writes between this read and its write, once. */
    race: null as string[] | null
}));

vi.mock("@polaris/db", () => {
    const sql = (strings: TemplateStringsArray, ...values: unknown[]) => ({ sql: strings.join("?"), values });
    return {
        Prisma: { sql },
        prisma: {
            agentSession: {
                findFirst: vi.fn(async ({ where }: { where: { id: string; startedById: string } }) => {
                    const row = store.sessions.find((entry) => entry.id === where.id && entry.startedById === where.startedById);
                    return row ? { tags: [...row.tags] } : null;
                }),
                updateMany: vi.fn(
                    async ({ where, data }: { where: { id: string; startedById: string; tags: { equals: string[] } }; data: { tags: string[] } }) => {
                        const row = store.sessions.find((entry) => entry.id === where.id && entry.startedById === where.startedById);
                        if (!row) return { count: 0 };
                        if (store.race) {
                            row.tags = store.race;
                            store.race = null;
                        }
                        if (JSON.stringify(row.tags) !== JSON.stringify(where.tags.equals)) return { count: 0 };
                        row.tags = data.tags;
                        return { count: 1 };
                    }
                )
            },
            $executeRaw: vi.fn(async (query: { sql: string; values: unknown[] }) => {
                store.raw.push(query);
                return 3;
            }),
            $queryRaw: vi.fn(async (query: { sql: string; values: unknown[] }) => {
                store.raw.push(query);
                return [{ tag: "bug" }, { tag: "infra" }];
            })
        }
    };
});

const tags = await import("@/lib/agents/session-tags");
const shared = await import("@/lib/agents/session-lifecycle-shared");

beforeEach(() => {
    store.sessions = [
        { id: "mine", startedById: "me", tags: ["bug"] },
        { id: "theirs", startedById: "them", tags: [] }
    ];
    store.raw = [];
    store.race = null;
});

describe("a tag", () => {
    it("is stored trimmed, lowercased and dashed", () => {
        expect(shared.normalizeTag("  Release Blocker ")).toBe("release-blocker");
        expect(shared.sessionTagSchema.parse("Área/Front")).toBe("área/front");
        expect(shared.sessionTagSchema.safeParse("-leading").success).toBe(false);
        expect(shared.sessionTagSchema.safeParse("a".repeat(33)).success).toBe(false);
        expect(shared.sessionTagSchema.safeParse("<script>").success).toBe(false);
        expect(shared.sessionTagSchema.safeParse("").success).toBe(false);
    });

    it("is on a session once, in the order it was added, up to the ceiling", () => {
        expect(shared.nextTags(["a"], ["B", "a", "c"], [])).toEqual(["a", "b", "c"]);
        expect(shared.nextTags(["a", "b"], [], ["A"])).toEqual(["b"]);
        const full = Array.from({ length: shared.SESSION_TAGS_MAX }, (_, at) => `t${at}`);
        expect(shared.nextTags(full, ["one-more"], [])).toBeNull();
        expect(shared.nextTags(full, ["one-more"], ["t0"])).toHaveLength(shared.SESSION_TAGS_MAX);
    });
});

describe("editing a session's tags", () => {
    it("works on the person's own session", async () => {
        expect(await tags.editSessionTags("me", "mine", { add: ["Infra"] })).toEqual({ tags: ["bug", "infra"] });
        expect(await tags.editSessionTags("me", "mine", { remove: ["bug"] })).toEqual({ tags: ["infra"] });
    });

    it("never touches somebody else's", async () => {
        expect(await tags.editSessionTags("me", "theirs", { add: ["x"] })).toEqual({ refusal: "notFound" });
        expect(store.sessions[1]!.tags).toEqual([]);
    });

    it("keeps another tab's change that landed first", async () => {
        store.race = ["bug", "from-the-other-tab"];
        expect(await tags.editSessionTags("me", "mine", { add: ["mine"] })).toEqual({ tags: ["bug", "from-the-other-tab", "mine"] });
    });

    it("refuses past the ceiling", async () => {
        store.sessions[0]!.tags = Array.from({ length: shared.SESSION_TAGS_MAX }, (_, at) => `t${at}`);
        expect(await tags.editSessionTags("me", "mine", { add: ["x"] })).toEqual({ refusal: "tooMany" });
    });
});

describe("a tag across every session", () => {
    it("is renamed in one statement scoped to the person", async () => {
        expect(await tags.renameTag("me", "Bug", "Defect")).toBe(3);
        const query = store.raw[0]!;
        expect(query.sql).toContain('WHERE "startedById" = ?::uuid');
        expect(query.values).toEqual(["bug", "defect", "defect", "me", "bug"]);
    });

    it("is not renamed to itself", async () => {
        expect(await tags.renameTag("me", "bug", " BUG ")).toBe(0);
        expect(store.raw).toHaveLength(0);
    });

    it("is removed in one statement scoped to the person", async () => {
        await tags.deleteTag("me", "bug");
        expect(store.raw[0]!.sql).toContain("array_remove");
        expect(store.raw[0]!.values).toEqual(["bug", "me", "bug"]);
    });

    it("is listed for the person alone, bounded", async () => {
        expect(await tags.listTags("me")).toEqual(["bug", "infra"]);
        expect(store.raw[0]!.values).toEqual(["me", shared.SESSION_TAG_LIST_MAX]);
        expect(store.raw[0]!.sql).toContain("LIMIT");
    });
});

import { actor, fakeDb } from "./fake-db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    store: { current: null as unknown },
    adapter: {
        kind: "computer",
        createPermission: "remote-desktops.manage",
        load: vi.fn(),
        authorizeSource: vi.fn(),
        authorizeDestination: vi.fn(),
        refuses: vi.fn(),
        clash: vi.fn(),
        preview: vi.fn(),
        move: vi.fn()
    },
    audit: vi.fn(async () => undefined)
}));

vi.mock("@polaris/db", () => ({
    prisma: new Proxy({}, { get: (_t, key) => (mocks.store.current as Record<string | symbol, unknown>)[key] })
}));
vi.mock("@/lib/transfer/registry", () => ({ adapterFor: () => mocks.adapter }));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: vi.fn() }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: mocks.audit }));
vi.mock("@/lib/people-search", () => ({ resolveNamedAccount: vi.fn() }));
vi.mock("@polaris/auth", () => ({ userHasPermission: vi.fn() }));
vi.mock("@/lib/orgs/org-service", () => ({ orgIdsWhere: vi.fn(async () => []) }));

import { TransferError } from "@/lib/transfer/errors";
import { MAX_BULK_TRANSFER } from "@/lib/transfer/kinds";
import { bulkLeader, previewBulk, requestBulk } from "@/lib/transfer/bulk";

const ME = "11111111-1111-4111-8111-111111111111";
const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const A = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";
const B = "cccccccc-cccc-4ccc-8ccc-cccccccccc02";

const subjects: Record<string, { id: string; name: string; orgId: string | null; userId: string | null }> = {
    [A]: { id: A, name: "Front", orgId: null, userId: ME },
    [B]: { id: B, name: "Back", orgId: null, userId: ME }
};
const toOrg = { type: "org", orgId: ORG } as const;

let db: ReturnType<typeof fakeDb>;
beforeEach(() => {
    db = fakeDb();
    mocks.store.current = db;
    for (const fn of Object.values(mocks.adapter)) if (typeof fn === "function") (fn as ReturnType<typeof vi.fn>).mockReset();
    mocks.audit.mockClear();
    const a = mocks.adapter;
    a.load.mockImplementation(async (id: string) => subjects[id] ?? null);
    a.authorizeSource.mockResolvedValue(true);
    a.authorizeDestination.mockResolvedValue(true);
    a.refuses.mockResolvedValue(null);
    a.clash.mockResolvedValue(null);
    a.preview.mockResolvedValue({ moves: [{ key: "sessions", count: 2 }], drops: [] });
    a.move.mockResolvedValue({ moves: [{ key: "sessions", count: 2 }], drops: [] });
});

const input = { kind: "computer", ids: [A, B], target: toOrg } as never;
const refusal = async (run: Promise<unknown>) => (await run.then(() => null, (caught: unknown) => caught)) as TransferError | null;

describe("moving a selection", () => {
    it("moves every one in a single transaction, and says so in the audit trail", async () => {
        const done = await requestBulk(actor(ME), input);
        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(mocks.adapter.move).toHaveBeenCalledTimes(2);
        expect(done).toMatchObject({ status: "moved", moved: 2, impact: { moves: [{ key: "sessions", count: 4 }] } });
        expect(mocks.audit).toHaveBeenCalledTimes(2);
    });

    it("moves nothing when one of them cannot be let go of, and calls it not found", async () => {
        mocks.adapter.authorizeSource.mockImplementation(async (_actor: unknown, subject: { id: string }) => subject.id !== B);
        expect((await refusal(requestBulk(actor(ME), input)))?.code).toBe("notFound");
        expect(mocks.adapter.move).not.toHaveBeenCalled();
    });

    it("moves nothing when one is gone", async () => {
        const gone = { ...input, ids: [A, "cccccccc-cccc-4ccc-8ccc-cccccccccc09"] } as never;
        expect((await refusal(requestBulk(actor(ME), gone)))?.code).toBe("notFound");
    });

    it("is never offered to another person", async () => {
        const toPerson = { kind: "computer", ids: [A, B], target: { type: "person", identifier: "ana" } } as never;
        expect((await refusal(requestBulk(actor(ME), toPerson)))?.code).toBe("unsupported");
        expect((await refusal(previewBulk(actor(ME), toPerson)))?.code).toBe("unsupported");
    });

    it("takes one shelf's things only", async () => {
        subjects[B] = { ...subjects[B]!, orgId: ORG, userId: null };
        try {
            expect((await refusal(requestBulk(actor(ME), input)))?.code).toBe("unsupported");
        } finally {
            subjects[B] = { id: B, name: "Back", orgId: null, userId: ME };
        }
    });

    it("refuses a selection already at the destination, and one too big", async () => {
        const home = { kind: "computer", ids: [A, B], target: { type: "self" } } as never;
        expect((await refusal(requestBulk(actor(ME), home)))?.code).toBe("sameOwner");
        const many = { kind: "computer", ids: Array.from({ length: MAX_BULK_TRANSFER + 1 }, (_, i) => `cccccccc-cccc-4ccc-8ccc-${String(i).padStart(12, "0")}`), target: toOrg } as never;
        expect((await refusal(requestBulk(actor(ME), many)))?.code).toBe("tooMany");
    });

    it("refuses the whole move when the destination cannot hold them", async () => {
        mocks.adapter.authorizeDestination.mockResolvedValue(false);
        expect((await refusal(requestBulk(actor(ME), input)))?.code).toBe("notAllowedDestination");
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it("stops the whole move when two of them clash once the first has landed", async () => {
        // Clean up front; inside the transaction the second meets the first.
        mocks.adapter.clash.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce({ kind: "address", value: "pc.lan" });
        const caught = await refusal(requestBulk(actor(ME), input));
        expect(caught?.code).toBe("addressTaken");
        expect(caught?.value).toBe("pc.lan");
        expect(mocks.audit).not.toHaveBeenCalled();
    });

    it("starts over when one moved while the caller was deciding", async () => {
        mocks.adapter.load.mockImplementation(async (id: string, tx?: unknown) => (tx && id === B ? { ...subjects[B]!, orgId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", userId: null } : (subjects[id] ?? null)));
        expect((await refusal(requestBulk(actor(ME), input)))?.code).toBe("busy");
    });

    it("answers a second try as done, moving nothing again", async () => {
        mocks.adapter.load.mockImplementation(async (id: string, tx?: unknown) => (tx ? { ...subjects[id]!, orgId: ORG, userId: null } : subjects[id]));
        const done = await requestBulk(actor(ME), input);
        expect(done.moved).toBe(0);
        expect(mocks.adapter.move).not.toHaveBeenCalled();
    });
});

describe("previewing a selection", () => {
    it("adds up what each one carries and counts nothing twice", async () => {
        const preview = await previewBulk(actor(ME), { ...(input as object), ids: [A, A, B] } as never);
        expect(preview.mode).toBe("now");
        expect(preview.impact.moves).toEqual([{ key: "sessions", count: 4 }]);
        expect(mocks.adapter.preview).toHaveBeenCalledTimes(2);
    });
});

describe("the destinations of a selection", () => {
    it("answer for the first one once all of them are the caller's", async () => {
        expect(await bulkLeader(actor(ME), "computer", [A, B])).toBe(A);
    });

    it("refuse when one is not", async () => {
        mocks.adapter.authorizeSource.mockImplementation(async (_actor: unknown, subject: { id: string }) => subject.id !== B);
        expect((await refusal(bulkLeader(actor(ME), "computer", [A, B])))?.code).toBe("notFound");
    });
});

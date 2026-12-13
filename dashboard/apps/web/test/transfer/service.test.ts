import { actor, fakeDb } from "./fake-db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    store: { current: null as unknown },
    adapter: {
        kind: "project",
        createPermission: "deploy.manage",
        load: vi.fn(),
        authorizeSource: vi.fn(),
        authorizeDestination: vi.fn(),
        refuses: vi.fn(),
        clash: vi.fn(),
        preview: vi.fn(),
        move: vi.fn()
    },
    notify: vi.fn(async () => undefined),
    audit: vi.fn(async () => undefined),
    person: vi.fn(),
    personById: vi.fn()
}));

vi.mock("@polaris/db", () => ({
    prisma: new Proxy(
        {},
        { get: (_t, key) => (mocks.store.current as Record<string | symbol, unknown>)[key] }
    )
}));
vi.mock("@/lib/transfer/registry", () => ({ adapterFor: () => mocks.adapter }));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: mocks.notify }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: mocks.audit }));
vi.mock("@/lib/people-search", () => ({
    resolveNamedAccount: mocks.person,
    resolveAccountById: mocks.personById
}));
vi.mock("@polaris/auth", () => ({ userHasPermission: vi.fn() }));
vi.mock("@/lib/orgs/org-service", () => ({ orgIdsWhere: vi.fn(async () => []) }));

import { OFFER_TTL_MS } from "@/lib/transfer/kinds";
import { TransferError } from "@/lib/transfer/errors";
import {
    acceptOffer,
    declineOffer,
    listOffers,
    previewTransfer,
    requestTransfer
} from "@/lib/transfer/service";

const ME = "11111111-1111-4111-8111-111111111111";
const FRIEND = "22222222-2222-4222-8222-222222222222";
const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OFFER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const subject = { id: ID, name: "Shop", orgId: null, userId: ME };
const IMPACT = { moves: [{ key: "services", count: 2 }], drops: [] };

let db: ReturnType<typeof fakeDb>;
beforeEach(() => {
    db = fakeDb();
    mocks.store.current = db;
    for (const fn of Object.values(mocks.adapter))
        if (typeof fn === "function") (fn as ReturnType<typeof vi.fn>).mockReset();
    mocks.notify.mockClear();
    mocks.audit.mockClear();
    mocks.person.mockReset();
    mocks.personById.mockReset();
    const a = mocks.adapter;
    a.load.mockResolvedValue(subject);
    a.authorizeSource.mockResolvedValue(true);
    a.authorizeDestination.mockResolvedValue(true);
    a.refuses.mockResolvedValue(null);
    a.clash.mockResolvedValue(null);
    a.preview.mockResolvedValue(IMPACT);
    a.move.mockResolvedValue(IMPACT);
});

async function code(promise: Promise<unknown>): Promise<string | null> {
    try {
        await promise;
        return null;
    } catch (caught) {
        return caught instanceof TransferError ? caught.code : "other";
    }
}

describe("moving between owners the caller runs", () => {
    it("moves at once to an organization, inside one transaction, and audits both sides", async () => {
        const done = await requestTransfer(actor(ME), {
            kind: "project",
            id: ID,
            target: { type: "org", orgId: ORG }
        });
        expect(done.status).toBe("moved");
        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(mocks.adapter.move).toHaveBeenCalledWith(
            expect.anything(),
            subject,
            { type: "org", orgId: ORG },
            null
        );
        expect(mocks.audit).toHaveBeenCalledWith(
            expect.objectContaining({ orgId: ORG, action: "transfer.completed" })
        );
        expect(db.transferRequest.upsert).not.toHaveBeenCalled();
    });

    it("answers a thing the caller cannot let go of as not found", async () => {
        mocks.adapter.authorizeSource.mockResolvedValue(false);
        expect(
            await code(
                requestTransfer(actor(ME), { kind: "project", id: ID, target: { type: "self" } })
            )
        ).toBe("notFound");
        expect(mocks.adapter.move).not.toHaveBeenCalled();
    });

    it("refuses a destination the caller may not create in", async () => {
        mocks.adapter.authorizeDestination.mockResolvedValue(false);
        expect(
            await code(
                requestTransfer(actor(ME), {
                    kind: "project",
                    id: ID,
                    target: { type: "org", orgId: ORG }
                })
            )
        ).toBe("notAllowedDestination");
        expect(mocks.adapter.move).not.toHaveBeenCalled();
    });

    it("refuses moving to where it already is, and is harmless when repeated", async () => {
        expect(
            await code(
                requestTransfer(actor(ME), { kind: "project", id: ID, target: { type: "self" } })
            )
        ).toBe("sameOwner");
        // The second of two identical requests finds it already there.
        mocks.adapter.load
            .mockResolvedValueOnce(subject)
            .mockResolvedValueOnce({ ...subject, orgId: ORG, userId: null });
        const done = await requestTransfer(actor(ME), {
            kind: "project",
            id: ID,
            target: { type: "org", orgId: ORG }
        });
        expect(done).toEqual({ status: "moved", impact: { moves: [], drops: [] } });
        expect(mocks.adapter.move).not.toHaveBeenCalled();
    });

    it("refuses a name clash, and goes ahead with a free new name", async () => {
        mocks.adapter.clash.mockResolvedValue({ kind: "name", value: "Shop" });
        const input = { kind: "project", id: ID, target: { type: "org", orgId: ORG } } as const;
        expect(await code(requestTransfer(actor(ME), input))).toBe("nameTaken");
        mocks.adapter.clash.mockResolvedValue(null);
        await requestTransfer(actor(ME), { ...input, newName: " Store " });
        expect(mocks.adapter.move).toHaveBeenCalledWith(
            expect.anything(),
            subject,
            { type: "org", orgId: ORG },
            "Store"
        );
    });

    it("moves nothing when the move itself fails, and refuses when it changed meanwhile", async () => {
        mocks.adapter.move.mockRejectedValue(new Error("boom"));
        expect(
            await code(
                requestTransfer(actor(ME), {
                    kind: "project",
                    id: ID,
                    target: { type: "org", orgId: ORG }
                })
            )
        ).toBe("other");
        mocks.adapter.move.mockResolvedValue(IMPACT);
        mocks.adapter.load
            .mockResolvedValueOnce(subject)
            .mockResolvedValueOnce({ ...subject, userId: FRIEND });
        expect(
            await code(
                requestTransfer(actor(ME), {
                    kind: "project",
                    id: ID,
                    target: { type: "org", orgId: ORG }
                })
            )
        ).toBe("busy");
    });

    it("previews without changing anything", async () => {
        const preview = await previewTransfer(actor(ME), {
            kind: "project",
            id: ID,
            target: { type: "org", orgId: ORG }
        });
        expect(preview).toEqual({ name: "Shop", mode: "now", impact: IMPACT });
        expect(mocks.adapter.move).not.toHaveBeenCalled();
        expect(db.$transaction).not.toHaveBeenCalled();
    });
});

describe("offers to another person", () => {
    const target = { type: "person", identifier: "@friend" } as const;

    beforeEach(() => {
        mocks.person.mockResolvedValue({ id: FRIEND, name: "Friend", username: "friend" });
        db.user.findUnique.mockResolvedValue({
            id: FRIEND,
            isAdmin: false,
            bannedAt: null,
            disabledAt: null,
            name: "Me",
            username: "me"
        });
    });

    it("stores a one-day offer and tells the recipient, without moving anything", async () => {
        const before = Date.now();
        const done = await requestTransfer(actor(ME), { kind: "project", id: ID, target });
        expect(done.status).toBe("offered");
        expect(mocks.adapter.move).not.toHaveBeenCalled();
        const call = db.transferRequest.upsert.mock.calls[0]![0] as {
            create: { toUserId: string; expiresAt: Date };
        };
        expect(call.create.toUserId).toBe(FRIEND);
        expect(call.create.expiresAt.getTime() - before).toBeGreaterThanOrEqual(
            OFFER_TTL_MS - 1000
        );
        expect(call.create.expiresAt.getTime() - before).toBeLessThanOrEqual(OFFER_TTL_MS + 5000);
        expect(mocks.notify).toHaveBeenCalledWith(
            expect.objectContaining({
                userId: FRIEND,
                event: "account.transfer",
                actionRequired: true
            })
        );
    });

    it("answers an unknown person, and a person who cannot hold it", async () => {
        mocks.person.mockResolvedValue(null);
        expect(await code(requestTransfer(actor(ME), { kind: "project", id: ID, target }))).toBe(
            "personNotFound"
        );
        mocks.person.mockResolvedValue({ id: FRIEND, name: "Friend", username: "friend" });
        mocks.adapter.authorizeDestination.mockResolvedValue(false);
        expect(await code(requestTransfer(actor(ME), { kind: "project", id: ID, target }))).toBe(
            "notAllowedDestination"
        );
        expect(db.transferRequest.upsert).not.toHaveBeenCalled();
    });

    it("offers to a person picked off the directory list by id, held to the same lookup", async () => {
        const picked = { type: "user" as const, userId: FRIEND };
        mocks.personById.mockResolvedValue(null);
        expect(
            await code(requestTransfer(actor(ME), { kind: "project", id: ID, target: picked }))
        ).toBe("personNotFound");
        mocks.personById.mockResolvedValue({ id: FRIEND, name: "Friend", username: null });
        const done = await requestTransfer(actor(ME), { kind: "project", id: ID, target: picked });
        expect(done.status).toBe("offered");
        expect(mocks.personById).toHaveBeenCalledWith(expect.objectContaining({ id: ME }), FRIEND, {
            excludeViewer: true
        });
        expect(mocks.person).not.toHaveBeenCalled();
    });

    it("lists live offers and clears the lapsed ones", async () => {
        db.transferRequest.findMany.mockResolvedValue([
            {
                id: OFFER,
                kind: "project",
                resourceName: "Shop",
                newName: null,
                fromUserId: ME,
                expiresAt: new Date(Date.now() + 1000),
                createdAt: new Date()
            }
        ]);
        db.user.findMany.mockResolvedValue([{ id: ME, name: "Ana", username: "ana" }]);
        const offers = await listOffers(FRIEND);
        expect(db.transferRequest.deleteMany).toHaveBeenCalledWith({
            where: { toUserId: FRIEND, expiresAt: { lte: expect.any(Date) } }
        });
        expect(offers).toEqual([expect.objectContaining({ id: OFFER, name: "Shop", from: "Ana" })]);
    });

    describe("answering", () => {
        const offer = (expiresIn: number) => ({
            id: OFFER,
            kind: "project",
            resourceId: ID,
            resourceName: "Shop",
            fromUserId: ME,
            fromOrgId: null,
            toUserId: FRIEND,
            newName: null,
            expiresAt: new Date(Date.now() + expiresIn)
        });

        beforeEach(() => {
            db.user.findUnique.mockResolvedValue({
                id: ME,
                isAdmin: false,
                bannedAt: null,
                disabledAt: null,
                name: "Ana",
                username: "ana"
            });
        });

        it("accepting re-checks both sides, moves it and removes the offer in one transaction", async () => {
            db.transferRequest.findFirst.mockResolvedValue(offer(60_000));
            await acceptOffer(actor(FRIEND), OFFER);
            expect(mocks.adapter.authorizeSource).toHaveBeenCalledWith(
                { id: ME, isAdmin: false },
                subject
            );
            expect(mocks.adapter.authorizeDestination).toHaveBeenCalledWith(actor(FRIEND), {
                type: "user",
                userId: FRIEND
            });
            expect(mocks.adapter.move).toHaveBeenCalledWith(
                expect.anything(),
                subject,
                { type: "user", userId: FRIEND },
                null
            );
            expect(db.transferRequest.deleteMany).toHaveBeenCalled();
            expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: ME }));
        });

        it("does nothing once the offer has lapsed", async () => {
            db.transferRequest.findFirst.mockResolvedValue(offer(-1000));
            expect(await code(acceptOffer(actor(FRIEND), OFFER))).toBe("expired");
            expect(mocks.adapter.move).not.toHaveBeenCalled();
            expect(db.transferRequest.deleteMany).toHaveBeenCalledWith({ where: { id: OFFER } });
        });

        it("is not for anybody but the recipient", async () => {
            db.transferRequest.findFirst.mockResolvedValue(null);
            expect(await code(acceptOffer(actor(ME), OFFER))).toBe("notFound");
            expect(db.transferRequest.findFirst).toHaveBeenCalledWith({
                where: { id: OFFER, toUserId: ME }
            });
        });

        it("fails and clears the offer when the sender can no longer let it go", async () => {
            db.transferRequest.findFirst.mockResolvedValue(offer(60_000));
            mocks.adapter.authorizeSource.mockResolvedValue(false);
            expect(await code(acceptOffer(actor(FRIEND), OFFER))).toBe("notFound");
            expect(mocks.adapter.move).not.toHaveBeenCalled();
            expect(db.transferRequest.deleteMany).toHaveBeenCalledWith({ where: { id: OFFER } });
        });

        it("declining removes the offer, moves nothing and tells the sender", async () => {
            db.transferRequest.findFirst.mockResolvedValue(offer(60_000));
            await declineOffer(actor(FRIEND), OFFER);
            expect(db.transferRequest.deleteMany).toHaveBeenCalledWith({ where: { id: OFFER } });
            expect(mocks.adapter.move).not.toHaveBeenCalled();
            expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: ME }));
        });
    });
});

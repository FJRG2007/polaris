/**
 * The Transfer dialog's actions (`app/(app)/transfer-actions.ts`) go through
 * the shared second-factor guard before anything moves: a refusal comes back
 * as is and nothing is transferred; a move that only brings something already
 * yours to your own account skips it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    needs: true,
    refusal: null as null | { error: string; code: string; stepUp?: true }
}));
const requestTransfer = vi.fn(async () => ({
    status: "moved" as const,
    impact: { moves: [], drops: [] }
}));
const requestBulk = vi.fn(async () => ({
    status: "moved" as const,
    impact: { moves: [], drops: [] },
    moved: 2
}));
const transferProofRefusal = vi.fn(async (_user: unknown) => state.refusal);
const withTransferProof = vi.fn(async (user: unknown, move: () => Promise<unknown>) => {
    const refused = await transferProofRefusal(user);
    return refused ? { refused } : { done: await move() };
});
const transferNeedsProof = vi.fn(async () => state.needs);

vi.mock("@/lib/session", () => ({
    requireUser: async () => ({ id: "user-me", isAdmin: false, sessionId: "s1" })
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/transfer/second-factor", () => ({
    transferProofRefusal,
    transferNeedsProof,
    withTransferProof
}));
vi.mock("@/lib/transfer/service", () => ({ requestTransfer }));
vi.mock("@/lib/transfer/bulk", () => ({ requestBulk }));
vi.mock("@/lib/people/directory-search", () => ({ searchDirectory: vi.fn() }));

const { transferAction, bulkTransferAction } = await import("@/app/(app)/transfer-actions");

const ID = "018f2b7a-0000-7000-8000-0000000000d1";
const ID2 = "018f2b7a-0000-7000-8000-0000000000d2";
const ORG = "018f2b7a-0000-7000-8000-0000000000e1";
const NO_FACTOR = { error: "errors.noSecondFactor", code: "no-second-factor" };

beforeEach(() => {
    state.needs = true;
    state.refusal = null;
    vi.clearAllMocks();
});

describe("transferAction", () => {
    it("refuses without a second factor and moves nothing", async () => {
        state.refusal = NO_FACTOR;
        expect(
            await transferAction({ kind: "project", id: ID, target: { type: "org", orgId: ORG } })
        ).toEqual(NO_FACTOR);
        expect(transferProofRefusal).toHaveBeenCalledWith(
            expect.objectContaining({ id: "user-me", sessionId: "s1" })
        );
        expect(requestTransfer).not.toHaveBeenCalled();
    });

    it("asks for the proof, then moves once it stands", async () => {
        state.refusal = { error: "errors.confirmFirst", code: "confirm-first", stepUp: true };
        expect(
            await transferAction({ kind: "project", id: ID, target: { type: "org", orgId: ORG } })
        ).toEqual(expect.objectContaining({ stepUp: true }));
        state.refusal = null;
        expect(
            await transferAction({ kind: "project", id: ID, target: { type: "org", orgId: ORG } })
        ).toEqual(expect.objectContaining({ status: "moved" }));
        expect(requestTransfer).toHaveBeenCalledTimes(1);
    });

    it("brings something already yours to your account without asking", async () => {
        state.needs = false;
        state.refusal = NO_FACTOR;
        expect(await transferAction({ kind: "project", id: ID, target: { type: "self" } })).toEqual(
            expect.objectContaining({ status: "moved" })
        );
        expect(transferNeedsProof).toHaveBeenCalledWith(
            expect.objectContaining({ id: "user-me" }),
            "project",
            [ID],
            {
                type: "self"
            }
        );
        expect(transferProofRefusal).not.toHaveBeenCalled();
    });
});

describe("bulkTransferAction", () => {
    it("refuses the whole selection without the proof", async () => {
        state.refusal = NO_FACTOR;
        expect(
            await bulkTransferAction({
                kind: "project",
                ids: [ID, ID2],
                target: { type: "org", orgId: ORG }
            })
        ).toEqual(NO_FACTOR);
        expect(transferNeedsProof).toHaveBeenCalledWith(expect.anything(), "project", [ID, ID2], {
            type: "org",
            orgId: ORG
        });
        expect(requestBulk).not.toHaveBeenCalled();
    });

    it("moves the selection once proven", async () => {
        expect(
            await bulkTransferAction({
                kind: "project",
                ids: [ID, ID2],
                target: { type: "org", orgId: ORG }
            })
        ).toEqual(expect.objectContaining({ status: "moved" }));
        expect(requestBulk).toHaveBeenCalledTimes(1);
    });
});

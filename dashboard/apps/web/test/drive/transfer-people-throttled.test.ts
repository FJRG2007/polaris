/**
 * The people search behind Drive's send dialog and quick send answers a
 * throttled lookup with the shared "try again in N min" sentence, never a
 * thrown error the picker could only call a failed search.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ limited: false }));

vi.mock("@/lib/people/lookup-guard", () => {
    class LookupThrottled extends Error {
        constructor(readonly retryAfterMs: number) {
            super("lookup throttled");
        }
    }
    return {
        LookupThrottled,
        throttledMinutes: (error: LookupThrottled) => Math.ceil(error.retryAfterMs / 60_000)
    };
});
vi.mock("@/lib/people-search", async () => {
    const { LookupThrottled } = await import("@/lib/people/lookup-guard");
    return {
        findPeople: async () => {
            if (state.limited) throw new LookupThrottled(300_000);
            return { people: [{ id: "u1", name: "Fixture Person" }], withheld: 0 };
        }
    };
});
vi.mock("@/lib/drive-transfer-service", () => ({
    mayReceiveFrom: async (_sender: string, ids: string[]) => new Set(ids)
}));
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "me", isAdmin: false }) }));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => (key: string, values?: { minutes?: number }) =>
        values?.minutes === undefined ? key : `${key}:${values.minutes}`
}));
vi.mock("@/lib/transfer/second-factor", () => ({}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/orgs/org-service", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { findTransferPeopleAction } = await import("@/app/(app)/drive/transfer-actions");

beforeEach(() => {
    state.limited = false;
});

describe("findTransferPeopleAction", () => {
    it("lists who was found, marked by whether they take transfers", async () => {
        expect(await findTransferPeopleAction("fixture")).toEqual({
            results: [{ id: "u1", name: "Fixture Person", allowed: true }],
            withheld: 0
        });
    });

    it("answers a throttled lookup with the shared sentence", async () => {
        state.limited = true;
        expect(await findTransferPeopleAction("fixture")).toEqual({
            error: "directory.throttled:5"
        });
    });
});

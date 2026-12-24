/**
 * A recovery code spent for an account with no session (the guest portal's
 * second step): true once per code, struck off the stored set, and false for
 * every kind of no.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    userId: string;
    verified: boolean;
    backupCodes: string;
}

let row: Row | null = null;
let raceLost = false;

vi.mock("@polaris/db", () => ({
    prisma: {
        twoFactor: {
            findFirst: vi.fn(async () => row),
            updateMany: vi.fn(
                async ({ where, data }: { where: { id: string; backupCodes: string }; data: { backupCodes: string } }) => {
                    if (raceLost || !row || row.id !== where.id || row.backupCodes !== where.backupCodes)
                        return { count: 0 };
                    row = { ...row, backupCodes: data.backupCodes };
                    return { count: 1 };
                }
            )
        }
    }
}));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_AUTH_SECRET: "secret" }) }));
vi.mock("better-auth/crypto", () => ({
    symmetricDecrypt: async ({ data }: { data: string }) => {
        if (!data.startsWith("enc:")) throw new Error("unreadable");
        return data.slice(4);
    },
    symmetricEncrypt: async ({ data }: { data: string }) => `enc:${data}`
}));

const { spendRecoveryCodeForUser } = await import("../../src/totp");

const stored = (codes: string[]) => `enc:${JSON.stringify(codes)}`;
const left = () => JSON.parse((row?.backupCodes ?? "enc:[]").slice(4)) as string[];

beforeEach(() => {
    raceLost = false;
    row = {
        id: "t1",
        userId: "u1",
        verified: true,
        backupCodes: stored(["abcde-fghij", "klmno-pqrst"])
    };
});

describe("spending a recovery code", () => {
    it("spends a right code once and strikes it off the set", async () => {
        expect(await spendRecoveryCodeForUser("u1", "abcde-fghij")).toBe(true);
        expect(left()).toEqual(["klmno-pqrst"]);
        expect(await spendRecoveryCodeForUser("u1", "abcde-fghij")).toBe(false);
    });

    it("ignores case and spaces in what was typed", async () => {
        expect(await spendRecoveryCodeForUser("u1", " ABCDE-fghij ")).toBe(true);
    });

    it("refuses a wrong code and leaves the set as it was", async () => {
        const before = row!.backupCodes;
        expect(await spendRecoveryCodeForUser("u1", "zzzzz-zzzzz")).toBe(false);
        expect(row!.backupCodes).toBe(before);
    });

    it("refuses what cannot be a code without reading anything", async () => {
        expect(await spendRecoveryCodeForUser("u1", "12")).toBe(false);
        expect(await spendRecoveryCodeForUser("u1", "x".repeat(25))).toBe(false);
    });

    it("refuses an account with no factor and a set this instance cannot read", async () => {
        row = null;
        expect(await spendRecoveryCodeForUser("u1", "abcde-fghij")).toBe(false);
        row = { id: "t1", userId: "u1", verified: true, backupCodes: "garbage" };
        expect(await spendRecoveryCodeForUser("u1", "abcde-fghij")).toBe(false);
    });

    it("lets only one of two guests entering the same code in at once win", async () => {
        raceLost = true;
        expect(await spendRecoveryCodeForUser("u1", "abcde-fghij")).toBe(false);
        expect(left()).toEqual(["abcde-fghij", "klmno-pqrst"]);
    });
});

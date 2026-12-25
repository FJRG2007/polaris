/**
 * The one-time code Polaris Desktop trades for its own session after a sign-in
 * in the system browser: bound to the app's verifier (PKCE), good for two
 * minutes, and spent by the first attempt, right verifier or not.
 */

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    codeHash: string;
    challenge: string;
    userId: string;
    approvedBySessionId: string;
    expiresAt: Date;
}

let rows: Row[] = [];

vi.mock("@polaris/db", () => ({
    prisma: {
        desktopSignInGrant: {
            deleteMany: async ({ where }: { where: { expiresAt: { lt: Date } } }) => {
                const before = rows.length;
                rows = rows.filter((row) => row.expiresAt >= where.expiresAt.lt);
                return { count: before - rows.length };
            },
            create: async ({ data }: { data: Row }) => {
                rows.push({ ...data });
                return data;
            },
            delete: async ({ where }: { where: { codeHash: string } }) => {
                const row = rows.find((entry) => entry.codeHash === where.codeHash);
                if (!row) throw new Error("not found");
                rows = rows.filter((entry) => entry !== row);
                return row;
            }
        }
    }
}));

const { challengeOf, mintDesktopCode, redeemDesktopCode, DESKTOP_CODE_TTL_MS } =
    await import("@/lib/desktop-sign-in");

const USER = "00000000-0000-7000-8000-0000000000a1";
const SESSION = "00000000-0000-7000-8000-0000000000b1";
const VERIFIER = "fixture-verifier-0123456789abcdefghijklmnopqrstuvwxyz";
const NOW = 1_800_000_000_000;

async function mint(now = NOW) {
    return mintDesktopCode({
        userId: USER,
        sessionId: SESSION,
        challenge: challengeOf(VERIFIER),
        now
    });
}

beforeEach(() => {
    rows = [];
});

describe("a desktop sign-in code", () => {
    it("is exchanged once for the account that approved it", async () => {
        const code = await mint();
        expect(await redeemDesktopCode(code, VERIFIER, NOW + 1000)).toEqual({
            userId: USER,
            approvedBySessionId: SESSION
        });
    });

    it("keeps only a hash of the code", async () => {
        const code = await mint();
        expect(rows[0]?.codeHash).toBe(createHash("sha256").update(code).digest("hex"));
        expect(JSON.stringify(rows)).not.toContain(code);
    });

    it("is refused the second time", async () => {
        const code = await mint();
        await redeemDesktopCode(code, VERIFIER, NOW + 1000);
        expect(await redeemDesktopCode(code, VERIFIER, NOW + 2000)).toBeNull();
    });

    it("is refused once it has expired", async () => {
        const code = await mint();
        expect(await redeemDesktopCode(code, VERIFIER, NOW + DESKTOP_CODE_TTL_MS)).toBeNull();
    });

    it("is refused with another verifier, and spent by that attempt", async () => {
        const code = await mint();
        expect(await redeemDesktopCode(code, `${VERIFIER}-other`, NOW + 1000)).toBeNull();
        expect(await redeemDesktopCode(code, VERIFIER, NOW + 2000)).toBeNull();
    });

    it("is refused without a verifier, or with a malformed code", async () => {
        const code = await mint();
        expect(await redeemDesktopCode(code, undefined, NOW + 1000)).toBeNull();
        expect(await redeemDesktopCode("not a code", VERIFIER, NOW + 1000)).toBeNull();
    });

    it("clears codes that expired when a new one is minted", async () => {
        await mint(NOW);
        await mint(NOW + DESKTOP_CODE_TTL_MS + 1);
        expect(rows).toHaveLength(1);
    });
});

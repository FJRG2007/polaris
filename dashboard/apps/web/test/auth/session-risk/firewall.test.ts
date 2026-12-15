/**
 * `reportStolenAddress`: an address with a live, ordinarily-scored session on
 * it (a household, an office, the operator's own line) is never banned for a
 * breach somewhere else on the same address - the session that actually
 * breached is already ended, which is the part that mattered (BUG-0402).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface SessionStateRow {
    ip: string;
    expiresAt: Date;
    level: string | null;
}

let rows: SessionStateRow[] = [];
const bans: { ip: string; note: string | null }[] = [];

vi.mock("@polaris/db", () => ({
    prisma: {
        sessionState: {
            count: async ({
                where
            }: {
                where: { ip: string; session: { expiresAt: { gt: Date } } };
            }) =>
                rows.filter(
                    (row) =>
                        row.ip === where.ip &&
                        row.expiresAt > where.session.expiresAt.gt &&
                        row.level !== "high"
                ).length
        }
    }
}));
vi.mock("@/lib/waf-intel-service", () => ({
    recordWafBan: async (input: { ip: string; note: string | null }) => {
        bans.push({ ip: input.ip, note: input.note });
    },
    publishWafIntel: async () => undefined
}));

const { reportStolenAddress } = await import("../../../src/lib/session-risk/firewall");

beforeEach(() => {
    rows = [];
    bans.length = 0;
});

describe("reportStolenAddress", () => {
    it("bans an address with no ordinary session on it", async () => {
        await reportStolenAddress("203.0.113.9", "device-key");

        expect(bans).toEqual([{ ip: "203.0.113.9", note: "Used a stolen session (device-key)" }]);
    });

    it("never bans an address a live, ordinarily-scored session is still using", async () => {
        rows = [{ ip: "203.0.113.9", expiresAt: new Date(Date.now() + 60_000), level: null }];

        await reportStolenAddress("203.0.113.9", "device-key");

        expect(bans).toEqual([]);
    });

    it("still bans when every live session on the address is itself scored high", async () => {
        rows = [{ ip: "203.0.113.9", expiresAt: new Date(Date.now() + 60_000), level: "high" }];

        await reportStolenAddress("203.0.113.9", "device-key");

        expect(bans).toEqual([{ ip: "203.0.113.9", note: "Used a stolen session (device-key)" }]);
    });

    it("ignores a session on the address that has already expired", async () => {
        rows = [{ ip: "203.0.113.9", expiresAt: new Date(Date.now() - 60_000), level: null }];

        await reportStolenAddress("203.0.113.9", "device-key");

        expect(bans).toEqual([{ ip: "203.0.113.9", note: "Used a stolen session (device-key)" }]);
    });

    it("does nothing without an address", async () => {
        await reportStolenAddress(null, "device-key");

        expect(bans).toEqual([]);
    });
});

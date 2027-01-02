/** A deleted account is told to the services' guards while a sign-in of theirs could last. */

import { expect, it, vi } from "vitest";
import { EDGE_TOKEN_AWAY_SECONDS } from "@polaris/core/waf";

const NOW = 1_800_000_000_000;
const AWAY = EDGE_TOKEN_AWAY_SECONDS * 1000;
const forget = vi.fn(async (_query: unknown) => ({ count: 1 }));

vi.mock("@polaris/db", () => ({
    prisma: {
        setting: {
            findMany: async () => [
                { key: "edge-gone.lately", value: String(NOW - 1000) },
                { key: "edge-gone.long-ago", value: String(NOW - AWAY - 1) }
            ],
            deleteMany: (query: unknown) => forget(query)
        }
    }
}));

const { goneAccounts } = await import("@/lib/gone-accounts");

it("names the recent ones and forgets the rest", async () => {
    expect(await goneAccounts(NOW)).toEqual([["lately", NOW - 1000]]);
    expect(forget).toHaveBeenCalledWith({ where: { key: { in: ["edge-gone.long-ago"] } } });
});

/**
 * The instance-wide "watching since" mark that keeps a pre-existing install from
 * being told GitHub has never spoken, just because no event predates the fix.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

let rows = new Map<string, string>();

vi.mock("@polaris/db", () => ({
    prisma: {
        setting: {
            findUnique: async ({ where }: { where: { key: string } }) => {
                const value = rows.get(where.key);
                return value === undefined ? null : { value };
            },
            upsert: async ({
                where,
                update
            }: {
                where: { key: string };
                update: { value: string };
            }) => {
                rows.set(where.key, update.value);
                return { key: where.key };
            }
        }
    }
}));

const { readWebhookWatchingSince } = await import("@/lib/code-review/webhook-seen");

beforeEach(() => {
    rows = new Map();
});

describe("when this instance began watching for webhook events", () => {
    it("records the first time it is asked", async () => {
        const first = await readWebhookWatchingSince(1_700_000_000_000);
        expect(first.getTime()).toBe(1_700_000_000_000);
    });

    it("keeps the first mark on every later ask, never a newer one", async () => {
        const first = await readWebhookWatchingSince(1_700_000_000_000);
        const later = await readWebhookWatchingSince(1_800_000_000_000);
        expect(later.getTime()).toBe(first.getTime());
        expect(later.getTime()).not.toBe(1_800_000_000_000);
    });
});

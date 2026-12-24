import { beforeEach, describe, expect, it, vi } from "vitest";

const kept = new Map<string, string>();
const notify = vi.fn(async () => ({ inapp: "sent" }));

vi.mock("@/lib/notifications/dispatch", () => ({ notify }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => kept.get(key) ?? null,
    swapSetting: async (key: string, expected: string | null, value: string) => {
        if ((kept.get(key) ?? null) !== expected) return false;
        kept.set(key, value);
        return true;
    }
}));

const { announceRecap } = await import("@/lib/recap/announce");

beforeEach(() => {
    kept.clear();
    notify.mockClear();
});

describe("the notice that a year is ready", () => {
    it("is sent once per account and year, however many pages ask at once", async () => {
        await Promise.all([announceRecap("u1", 2026), announceRecap("u1", 2026)]);
        await announceRecap("u1", 2026);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith(
            expect.objectContaining({ userId: "u1", event: "year.recap", href: "/year" })
        );
        await announceRecap("u2", 2026);
        expect(notify).toHaveBeenCalledTimes(2);
    });
});

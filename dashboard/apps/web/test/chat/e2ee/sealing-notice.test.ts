import { beforeEach, describe, expect, it, vi } from "vitest";

const rows: { body: string }[] = [];
const posted = vi.fn(async (_channelId: string, body: string) => void rows.unshift({ body }));
vi.mock("@polaris/db", () => ({
    prisma: { chatMessage: { findFirst: vi.fn(async () => rows[0] ?? null) } }
}));
vi.mock("@/lib/chat/notices", () => ({ postNoticeBody: (...args: [string, string, string]) => posted(...args) }));

const { announceSealing } = await import("@/lib/chat/e2ee/sealing-notice");
const { SEALING_NOTICE_BODIES } = await import("@/lib/chat/notice-text");

describe("announceSealing (item 6)", () => {
    beforeEach(() => {
        rows.length = 0;
        posted.mockClear();
    });

    it("writes one plain system line when encryption starts, and not again for the same switch", async () => {
        expect(await announceSealing("c1", "on", "u1")).toBe(true);
        expect(await announceSealing("c1", "on", "u2")).toBe(false);
        expect(posted).toHaveBeenCalledTimes(1);
        expect(posted).toHaveBeenCalledWith("c1", SEALING_NOTICE_BODIES.on, "u1");
    });

    it("writes the matching line when it stops, only after it started", async () => {
        expect(await announceSealing("c1", "off")).toBe(false);
        await announceSealing("c1", "on");
        expect(await announceSealing("c1", "off")).toBe(true);
        expect(rows[0]!.body).toBe(SEALING_NOTICE_BODIES.off);
    });
});

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const find = vi.fn();
vi.mock("@/lib/automations/notice-records", () => ({ findNoticeRecord: find }));

const { resolveNoticeHref } = await import("@/lib/automations/notice-open");

const ID = "01890000-0000-7000-8000-000000000001";
const OWN = "/automations/a1";

describe("what a notice opens", () => {
    beforeEach(() => find.mockReset());

    it("keeps a step saved without a choice valid, and on the automation", async () => {
        const delivery = core.noticeDeliverySchema.parse({ bell: true });
        expect(delivery.open).toBeUndefined();
        expect(await resolveNoticeHref(delivery.open, "u1", OWN)).toBe(OWN);
    });

    it("takes each kind", () => {
        for (const open of [
            { kind: "automation" },
            { kind: "none" },
            { kind: "page", href: "/places/devices" },
            { kind: "record", app: "home", type: "device", id: ID }
        ])
            expect(core.noticeOpenSchema.safeParse(open).success).toBe(true);
    });

    it.each([
        "https://example.com",
        "javascript:alert(1)",
        "//example.com",
        "/\\example.com",
        "/drive/../admin",
        "drive",
        "/drive#x"
    ])("refuses %s as a screen", (href) => {
        expect(core.noticeOpenSchema.safeParse({ kind: "page", href }).success).toBe(false);
    });

    it("resolves each kind to its link", async () => {
        expect(await resolveNoticeHref({ kind: "automation" }, "u1", OWN)).toBe(OWN);
        expect(await resolveNoticeHref({ kind: "none" }, "u1", OWN)).toBe("");
        expect(await resolveNoticeHref({ kind: "page", href: "/drive" }, "u1", OWN)).toBe("/drive");
        expect(await resolveNoticeHref({ kind: "page", href: "/not-a-screen" }, "u1", OWN)).toBe(OWN);
        find.mockResolvedValueOnce({ href: "/places/devices?device=x" });
        const record = { kind: "record", app: "home", type: "device", id: ID } as const;
        expect(await resolveNoticeHref(record, "u1", OWN)).toBe("/places/devices?device=x");
        find.mockResolvedValueOnce(null);
        expect(await resolveNoticeHref(record, "u1", OWN)).toBe(OWN);
    });
});

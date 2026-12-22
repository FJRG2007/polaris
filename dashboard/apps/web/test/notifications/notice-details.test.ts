/**
 * What an opened notice lists under its message, and what its "Open ..." button
 * says and goes to.
 *
 * The complaint: pressing a notification only followed its link, so nobody saw
 * what it said beyond the title. The details are read from the metadata the
 * producer already stored - only the readable keys, never an id - and rows from
 * before any of this (no metadata, unreadable metadata) still open.
 */

import { describe, expect, it } from "vitest";
import { noticeDetails } from "@/lib/notifications/notice-details";
import { noticeTargetKind, safeNoticeHref } from "@/lib/notifications/notice-target";

describe("notice details", () => {
    it("lists the readable facts a producer recorded, in a fixed order", () => {
        const metadata = JSON.stringify({
            installedAppId: "app-1",
            address: "play.example.test",
            player: "Steve",
            reason: "Too many failures"
        });
        expect(noticeDetails(metadata)).toEqual([
            { key: "player", value: "Steve" },
            { key: "address", value: "play.example.test" },
            { key: "reason", value: "Too many failures" }
        ]);
    });

    it("never shows ids, flags or nested objects", () => {
        const metadata = JSON.stringify({
            personId: "u1",
            runId: "r1",
            requireInteraction: true,
            push: { tag: "x" },
            device: { name: "Laptop" }
        });
        expect(noticeDetails(metadata)).toEqual([]);
    });

    it("joins a recorded place into one location line", () => {
        const metadata = JSON.stringify({ ip: "203.0.113.7", city: "Madrid", country: "Spain" });
        expect(noticeDetails(metadata)).toEqual([
            { key: "ip", value: "203.0.113.7" },
            { key: "location", value: "Madrid, Spain" }
        ]);
    });

    it("reads an old row with no metadata, or metadata that does not parse, as no details", () => {
        expect(noticeDetails(null)).toEqual([]);
        expect(noticeDetails("")).toEqual([]);
        expect(noticeDetails("{not json")).toEqual([]);
        expect(noticeDetails("[1,2]")).toEqual([]);
        expect(noticeDetails('"text"')).toEqual([]);
    });

    it("cuts a very long value instead of drawing it whole", () => {
        const [detail] = noticeDetails(JSON.stringify({ error: "x".repeat(5000) }));
        expect(detail.value.length).toBeLessThan(1100);
    });
});

describe("where Open goes", () => {
    it("names the record the link lands on", () => {
        expect(noticeTargetKind("/tasks/t/abc")).toBe("task");
        expect(noticeTargetKind("/apps/deploy/p1?service=s1")).toBe("project");
        expect(noticeTargetKind("/game-servers/g1/security")).toBe("gameServer");
        expect(noticeTargetKind("/watch/server/host-1?alarm=a1")).toBe("alarm");
        expect(noticeTargetKind("/watch/service/s1")).toBe("service");
        expect(noticeTargetKind("/automations/webhooks?webhook=w1")).toBe("webhook");
        expect(noticeTargetKind("/automations/webhooks")).toBe("webhooks");
        expect(noticeTargetKind("/polar/settings/code-review/runs?run=r1")).toBe("run");
        // A notice from before code review moved into Polar.
        expect(noticeTargetKind("/automations/code-review/runs?run=r1")).toBe("run");
        expect(noticeTargetKind("/polar/settings/code-review/runs")).not.toBe("run");
        expect(noticeTargetKind("/apps/backups/res-1")).toBe("backup");
        expect(noticeTargetKind("/account/connections?provider=github")).toBe("connections");
        expect(noticeTargetKind("/chat/c/c1/m1")).toBe("message");
        expect(noticeTargetKind("/somewhere/new")).toBe("page");
        expect(noticeTargetKind("https://github.com/settings")).toBe("link");
    });

    it("refuses a link that is not a Polaris path or an http(s) address", () => {
        expect(safeNoticeHref("/tasks/t/1")).toEqual({ href: "/tasks/t/1", external: false });
        expect(safeNoticeHref("https://example.test/a")).toEqual({
            href: "https://example.test/a",
            external: true
        });
        expect(safeNoticeHref("javascript:alert(1)")).toBeNull();
        expect(safeNoticeHref("//evil.test/x")).toBeNull();
        expect(safeNoticeHref(null)).toBeNull();
        expect(safeNoticeHref("")).toBeNull();
    });
});

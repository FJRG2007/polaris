/**
 * One new device, one alert (BUG-0313): a session's sign-in alert, the alert of
 * the same device joining the sealed chats, and the alert of it being handed
 * the end-to-end key are one notice, named by the session, so the later ones
 * rewrite it in place - back to unread - instead of stacking beside it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[], report: { inapp: "sent" } as { inapp: string } }));

vi.mock("@/lib/notifications/dispatch", () => ({
    notify: async (input: Record<string, unknown>) => {
        sent.calls.push(input);
        return sent.report;
    }
}));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));

const sessions = await import("@/lib/notifications/session-events");
const security = await import("@/lib/notifications/security-events");

const SESSION = "0190f5f0-0000-7000-8000-0000000000a1";

beforeEach(() => {
    sent.calls = [];
    sent.report = { inapp: "sent" };
});

describe("a device's notice on the bell", () => {
    it("the sign-in and the key hand-over of one session share one notice", async () => {
        await sessions.notifySessionOpened({ userId: "user-1", origin: "Safari on iOS", sessionId: SESSION });
        expect(await security.notifyKeyDeviceAdded("user-1", "Safari on iOS", new Date("2026-12-06T10:00:00Z"), false, SESSION)).toBe(true);
        await security.notifySealedDeviceAdded("user-1", true, SESSION);
        const keys = sent.calls.map((call) => call.condition);
        expect(keys).toEqual([sessions.deviceNoticeKey(SESSION), sessions.deviceNoticeKey(SESSION), sessions.deviceNoticeKey(SESSION)]);
        // The later ones bring the notice back to unread: it now says something new.
        expect(sent.calls.slice(1).every((call) => call.resurface === true)).toBe(true);
        expect(sent.calls[1]).toMatchObject({ title: "security.key_device_added", href: "/account/sessions" });
    });

    it("without a session, each stays an alert of its own, as before", async () => {
        await sessions.notifySessionOpened({ userId: "user-1", origin: "Safari on iOS" });
        await security.notifyKeyDeviceAdded("user-1", "Safari on iOS", new Date());
        expect(sent.calls.map((call) => call.condition)).toEqual([undefined, undefined]);
    });

    it("answers that the bell does not hold the key alert when it was refused or turned off", async () => {
        sent.report = { inapp: "refused" };
        expect(await security.notifyKeyDeviceAdded("user-1", "Safari on iOS", new Date(), false, SESSION)).toBe(false);
        sent.report = { inapp: "updated" };
        expect(await security.notifyKeyDeviceAdded("user-1", "Safari on iOS", new Date(), false, SESSION)).toBe(true);
    });
});

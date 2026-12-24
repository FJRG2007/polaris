/**
 * Ending what a device has open: the sealed devices its sessions carried are
 * retired even when a later step fails, and on a retry that finds no session
 * left to delete.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ ended: 0, sessions: 1, appsFail: false }));

vi.mock("@polaris/db", () => ({
    prisma: {
        sessionState: { findMany: async () => [] },
        session: { deleteMany: async () => ({ count: calls.sessions }) },
        apiKey: {
            updateMany: async () => {
                if (calls.appsFail) throw new Error("database");
                return { count: 0 };
            }
        }
    }
}));
vi.mock("@/lib/chat/e2ee/device-handover", () => ({
    sessionsEnded: async () => void calls.ended++
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/notifications/session-events", () => ({
    notifySessionsClosed: async () => undefined
}));

vi.mock("@/lib/session-directory", () => ({ listUserSessions: async () => [] }));
vi.mock("@/lib/device-sessions/sessions", () => ({ listDeviceSessions: async () => [] }));
vi.mock("@/lib/extension/sessions", () => ({
    listExtensionSessions: async () => [],
    revokeExtensionSession: async () => ({ revoked: false })
}));

const { signOutDevice } = await import("@/lib/device-sessions/device-block");

const targets = {
    deviceKeys: [],
    sessionIds: ["gone"],
    deviceSessionIds: ["app"],
    extensionIds: []
};

beforeEach(() => Object.assign(calls, { ended: 0, sessions: 1, appsFail: false }));

describe("ending what a device has open", () => {
    it("retires its sealed devices before a later step can fail, and again on the retry", async () => {
        calls.appsFail = true;
        await expect(
            signOutDevice("user", targets as never, "current", "Phone")
        ).rejects.toThrow("database");
        expect(calls.ended).toBe(1);
        Object.assign(calls, { appsFail: false, sessions: 0 });
        await signOutDevice("user", targets as never, "current", "Phone");
        expect(calls.ended).toBe(2);
    });
});

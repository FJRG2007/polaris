/**
 * Admin > Security, "Respond to a breach": every browser session but the
 * administrator's ends, every extension connection ends through the per-account
 * path (so its vault clients go too), every remembered browser is forgotten,
 * and everyone is told through one critical announcement with a banner.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ADMIN = "11111111-1111-4111-8111-111111111111";
const deletedSessions: unknown[] = [];
const revokedFor: string[] = [];
let liveConnections: string[] = [];
const announcements: { title: string; body: string; severity: string; showBanner: boolean; audience: unknown }[] = [];
const audits: { action: string; metadata: unknown }[] = [];

vi.mock("@polaris/db", () => ({
    prisma: {
        session: {
            deleteMany: async (query: unknown) => (deletedSessions.push(query), { count: 7 })
        },
        extensionSession: {
            findMany: async () => [...new Set(liveConnections)].map((userId) => ({ userId }))
        },
        verification: { deleteMany: () => ({ count: 4 }) },
        trustedDevice: { deleteMany: () => ({ count: 4 }) },
        $transaction: async (operations: unknown[]) => Promise.all(operations)
    }
}));
vi.mock("@/lib/extension/sessions", () => ({
    revokeExtensionSessions: async (userId: string) => {
        revokedFor.push(userId);
        const count = liveConnections.filter((owner) => owner === userId).length;
        liveConnections = liveConnections.filter((owner) => owner !== userId);
        return count;
    }
}));
vi.mock("@/lib/announcements/service", () => ({
    createAnnouncement: async (_actor: string, input: (typeof announcements)[number]) => {
        announcements.push(input);
        return { reach: 12 };
    }
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (entry: { action: string; metadata: unknown }) => void audits.push(entry)
}));

const { respondToBreach } = await import("@/lib/breach-response");

beforeEach(() => {
    deletedSessions.length = 0;
    revokedFor.length = 0;
    announcements.length = 0;
    audits.length = 0;
    liveConnections = ["u1", "u1", "u2"];
});

describe("respondToBreach", () => {
    it("ends sessions but the administrator's, connections per account, passes, and tells everyone", async () => {
        const outcome = await respondToBreach(ADMIN, "admin-session", {
            endSessions: true,
            forgetTrusted: true,
            notifyUsers: true,
            message: null
        });
        expect(outcome).toEqual({ sessionsEnded: 7, connectionsEnded: 3, trustedForgotten: 4, usersNotified: 12 });
        expect(deletedSessions).toEqual([{ where: { id: { not: "admin-session" } } }]);
        expect(revokedFor).toEqual(["u1", "u2"]);
        expect(announcements).toHaveLength(1);
        expect(announcements[0]).toMatchObject({
            title: "breachNotice.title",
            body: "breachNotice.body",
            severity: "critical",
            showBanner: true,
            audience: { everyone: true }
        });
        expect(audits.map((entry) => entry.action)).toEqual(["admin.security.breach-response"]);
    });

    it("sends the administrator's own words, and does only what was chosen", async () => {
        const outcome = await respondToBreach(ADMIN, "admin-session", {
            endSessions: false,
            forgetTrusted: false,
            notifyUsers: true,
            message: "The backup drive was stolen on Monday."
        });
        expect(outcome).toEqual({ sessionsEnded: 0, connectionsEnded: 0, trustedForgotten: 0, usersNotified: 12 });
        expect(deletedSessions).toEqual([]);
        expect(revokedFor).toEqual([]);
        expect(announcements[0]?.body).toBe("The backup drive was stolen on Monday.");
    });

    it("ends every connection and stops once none are left", async () => {
        liveConnections = ["stuck"];
        const outcome = await respondToBreach(ADMIN, "admin-session", {
            endSessions: true,
            forgetTrusted: false,
            notifyUsers: false,
            message: null
        });
        expect(outcome.connectionsEnded).toBe(1);
    });
});

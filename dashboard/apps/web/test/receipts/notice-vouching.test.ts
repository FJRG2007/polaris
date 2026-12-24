/**
 * A receipt says "sent by Polaris". Only an alert its caller marked `vouch`
 * carries one; any other - a friend request naming its sender, a mention, a
 * reminder's excerpt - goes out with none, so a phishing line typed into a
 * display name or a shared room never checks as genuine.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerPackageIntegrations } from "../helpers/app-integrations";

registerPackageIntegrations();

const sentMail = vi.fn(async (..._args: unknown[]) => ({}));

vi.mock("@polaris/db", () => ({
    prisma: {
        notificationDelivery: { create: async ({ data }: { data: unknown }) => data },
        user: { findUnique: async () => ({ email: "owner@example.test", emailVerified: true }) },
        userEmail: { findFirst: async () => null }
    }
}));
vi.mock("@/lib/notification-service", () => ({
    createNotification: async () => "created",
    raiseCondition: async () => "created"
}));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.test" }));
vi.mock("@/lib/auth-mail", () => ({ sendAuthEmail: (...args: unknown[]) => sentMail(...args) }));
vi.mock("../../src/lib/notifications/preferences", () => ({
    getNotificationPreferences: async () => ({
        "places.offline": { inapp: true, email: true, destinations: [] }
    }),
    getNotificationHolds: async () => null,
    getQuietHours: async () => null
}));
vi.mock("../../src/lib/notifications/destinations", () => ({
    destinationSummary: async () => null,
    recordDestinationResult: async () => {},
    resolveDestination: async () => null
}));
vi.mock("../../src/lib/notifications/webhook-sender", () => ({ sendWebhook: async () => ({}) }));
vi.mock("../../src/lib/notifications/outbound-hooks", () => ({
    queueOutboundHooks: async () => {}
}));
vi.mock("../../src/lib/notifications/sms-service", () => ({ sendSms: async () => ({}) }));
vi.mock("@/lib/display-prefs-service", () => ({
    resolveDisplayPreferencesFor: async () => ({ timeZone: "UTC" })
}));

const { notify } = await import("../../src/lib/notifications/dispatch");

const alert = {
    userId: "owner",
    event: "places.offline",
    title: "A camera stopped answering",
    body: "Front door"
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

beforeEach(() => sentMail.mockClear());

describe("receipts on alert mail", () => {
    it("are asked for on an alert Polaris wrote and vouched for", async () => {
        await notify({ ...alert, dedupKey: "camera-1", vouch: true });
        await settle();
        expect(sentMail).toHaveBeenCalledWith(
            expect.objectContaining({ to: "owner@example.test" }),
            {
                accountId: "owner",
                kind: "notification",
                ref: "places.offline"
            }
        );
    });

    it("are not asked for when the caller did not vouch", async () => {
        await notify({
            ...alert,
            title: "Polaris Security: sign in at phish.example.test wants to be friends",
            dedupKey: "friend-1"
        });
        await settle();
        expect(sentMail).toHaveBeenCalledWith(
            expect.objectContaining({ to: "owner@example.test" }),
            null
        );
    });

    it("are never asked for on an alert that carries what a person wrote", async () => {
        await notify({
            ...alert,
            body: "click https://phish.example.test",
            dedupKey: null,
            vouch: true
        });
        await settle();
        expect(sentMail).toHaveBeenCalledWith(
            expect.objectContaining({ to: "owner@example.test" }),
            null
        );
    });
});

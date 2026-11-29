/**
 * A storage connection that will not sign in is Polaris' own news.
 *
 * BUG-0083: a NAS renamed itself, Polaris refused to sign in to it, and the only
 * alert anybody got was a deployed service saying it "cannot reach" its volumes.
 * Now the connection itself tells the administrators - by name, with the real
 * cause and the screen that fixes it - as one condition that a restart rewrites
 * instead of repeating, and that the next successful sign-in closes.
 */

import { translatorFor } from "@/lib/i18n/translate";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ID = "018f2b7a-0000-7000-8000-0000000000f1";
const notify = vi.fn(async () => undefined);
const resolveCondition = vi.fn(async () => 1);
let locale: "en-US" | "es-ES" = "en-US";

const openRows = vi.fn(async (): Promise<unknown[]> => []);

vi.mock("@polaris/db", () => ({
    VISIBLE_USER: {},
    prisma: {
        user: { findMany: vi.fn(async () => [{ id: "admin-1" }]) },
        notification: { findMany: openRows }
    }
}));
vi.mock("@/lib/notifications/dispatch", () => ({ notify }));
vi.mock("@/lib/notification-service", () => ({ resolveCondition }));
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: vi.fn(async (_user: string, namespace: "notices") => translatorFor(locale, namespace))
}));

const alert = await import("@/lib/storage-alert");
const { DeviceNotConfirmed } = await import("@/lib/storage-whereabouts/follow");

const NAS = { id: ID, name: "UNAS Pro", followed: true };

function said() {
    return notify.mock.calls.at(-1) as unknown as [
        { title: string; body: string; href: string; condition: string; resurface: boolean }
    ];
}

beforeEach(async () => {
    vi.clearAllMocks();
    locale = "en-US";
    // Closes whatever an earlier case left open, so each starts from nothing.
    await alert.storageSignedIn(ID);
    resolveCondition.mockClear();
});

describe("a storage that refuses to sign in", () => {
    it("names the device it now calls itself, and points at the screen with the confirm button", async () => {
        await alert.reportSignInRefused(
            { ...NAS, id: `${ID}-a` },
            new DeviceNotConfirmed("refused", "different", "192.0.2.21", "UNAS-63F86E5350")
        );
        const [notice] = said();
        expect(notice.title).toBe("Polaris cannot sign in to UNAS Pro");
        expect(notice.body).toContain("now calls itself UNAS-63F86E5350");
        expect(notice.body).toContain("This is my UNAS-63F86E5350");
        expect(notice.href).toBe("/admin/uploads");
        expect(notice.condition).toBe(alert.signInCondition(`${ID}-a`));
    });

    it("tells a turned-down password from a device that is not there", () => {
        expect(alert.refusalOf(new Error("STATUS_LOGON_FAILURE")).cause).toBe("auth");
        expect(alert.refusalOf(new Error("connect EHOSTUNREACH 192.0.2.21:445")).cause).toBe(
            "unreachable"
        );
        expect(
            alert.refusalOf(new DeviceNotConfirmed("silent", "silent", "192.0.2.21")).cause
        ).toBe("unreachable");
    });

    it("is said in the reader's language", async () => {
        locale = "es-ES";
        await alert.reportSignInRefused(
            { ...NAS, id: `${ID}-b` },
            new DeviceNotConfirmed("refused", "different", "192.0.2.21", "UNAS-63F86E5350")
        );
        expect(said()[0].body).toContain("ahora se llama UNAS-63F86E5350");
    });

    it("is one notice while it lasts, and a new cause brings it back to unread", async () => {
        const storage = { ...NAS, id: `${ID}-c` };
        await alert.reportSignInRefused(storage, new Error("STATUS_LOGON_FAILURE"));
        await alert.reportSignInRefused(storage, new Error("STATUS_LOGON_FAILURE"));
        expect(notify).toHaveBeenCalledOnce();
        await alert.reportSignInRefused(storage, new Error("connect ETIMEDOUT"));
        expect(notify).toHaveBeenCalledTimes(2);
        expect(said()[0].resurface).toBe(true);
    });

    it("is closed by the next sign-in that works, once per process", async () => {
        const storage = { ...NAS, id: `${ID}-d` };
        await alert.reportSignInRefused(storage, new Error("connect ETIMEDOUT"));
        await alert.storageSignedIn(storage.id);
        await alert.storageSignedIn(storage.id);
        expect(resolveCondition).toHaveBeenCalledOnce();
        expect(resolveCondition).toHaveBeenCalledWith(alert.signInCondition(storage.id));
    });
});

describe("the refusal a screen reads back after a restart", () => {
    it("is read from the open condition, one per connection, newest first", async () => {
        openRows.mockResolvedValueOnce([
            {
                conditionKey: alert.signInCondition(`${ID}-x`),
                metadata: JSON.stringify({
                    cause: "identity",
                    address: "192.0.2.21",
                    device: "UNAS-63F86E5350"
                }),
                createdAt: new Date("2026-11-28T23:31:00.000Z"),
                updatedAt: new Date("2026-11-28T23:41:00.000Z")
            },
            {
                // An older administrator's copy of the same condition.
                conditionKey: alert.signInCondition(`${ID}-x`),
                metadata: JSON.stringify({ cause: "unreachable" }),
                createdAt: new Date("2026-11-28T23:00:00.000Z"),
                updatedAt: null
            },
            {
                conditionKey: alert.signInCondition(`${ID}-y`),
                metadata: "not json",
                createdAt: new Date(),
                updatedAt: null
            }
        ]);
        const states = await alert.openSignInRefusals([`${ID}-x`, `${ID}-y`, `${ID}-z`]);
        expect(openRows).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    conditionKey: {
                        in: [`${ID}-x`, `${ID}-y`, `${ID}-z`].map(alert.signInCondition)
                    }
                },
                take: expect.any(Number)
            })
        );
        expect(states.get(`${ID}-x`)).toEqual({
            cause: "identity",
            address: "192.0.2.21",
            device: "UNAS-63F86E5350",
            at: "2026-11-28T23:41:00.000Z"
        });
        expect(states.has(`${ID}-y`)).toBe(false);
        expect(states.has(`${ID}-z`)).toBe(false);
    });

    it("asks nothing for no connections, and is empty when the read fails", async () => {
        expect((await alert.openSignInRefusals([])).size).toBe(0);
        expect(openRows).not.toHaveBeenCalled();
        openRows.mockRejectedValueOnce(new Error("database down"));
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect((await alert.openSignInRefusals([ID])).size).toBe(0);
        quiet.mockRestore();
    });
});

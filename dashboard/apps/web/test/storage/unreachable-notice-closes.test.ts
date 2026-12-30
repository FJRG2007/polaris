/**
 * The "storage is not reachable" notice closes once the storage takes a file.
 *
 * It used to be written as a one-off asking for action, so it kept saying
 * "action required" on the bell long after the NAS was back - and a slow moment
 * from a device that still answered asked for action it never needed.
 */

import { translatorFor } from "@/lib/i18n/translate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchOutcome } from "@/lib/storage-whereabouts/follow";

const ID = "018f2b7a-0000-7000-8000-0000000000e6";
const notify = vi.fn(async () => undefined);
const resolveCondition = vi.fn(async () => 1);
const updateMany = vi.fn(async () => ({ count: 1 }));
let outcome: SearchOutcome;

vi.mock("@polaris/db", () => ({
    VISIBLE_USER: {},
    prisma: {
        user: { findMany: vi.fn(async () => [{ id: "admin-1" }]) },
        notification: { updateMany }
    }
}));
vi.mock("@/lib/notifications/dispatch", () => ({ notify }));
vi.mock("@/lib/notification-service", () => ({ resolveCondition }));
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: vi.fn(async (_user: string, namespace: "notices") => translatorFor("en-US", namespace))
}));
vi.mock("@/lib/storage-whereabouts/follow", () => ({ searchFor: vi.fn(async () => outcome) }));

const alert = await import("@/lib/storage-alert");

type Sent = { actionRequired: boolean; condition?: string };
const sent = (): Sent => (notify.mock.calls.at(-1) as unknown as [Sent])[0];

beforeEach(() => {
    vi.clearAllMocks();
    alert.storageAnswered(ID);
});

describe("the unreachable notice", () => {
    it("is held as a condition of that storage", async () => {
        outcome = { kind: "gone", address: "192.0.2.10" };
        await alert.reportStorageUnreachable({ id: ID, name: "Office NAS" });
        expect(sent().condition).toBe(alert.unreachableCondition(ID));
        expect(sent().actionRequired).toBe(true);
    });

    it("asks for nothing when the device answers and was only slow", async () => {
        outcome = { kind: "answering", address: "192.0.2.10" };
        await alert.reportStorageUnreachable({ id: ID, name: "Office NAS", stalled: true });
        expect(sent().actionRequired).toBe(false);
    });

    it("closes when the storage takes a file, once per process", async () => {
        outcome = { kind: "gone", address: "192.0.2.10" };
        await alert.reportStorageUnreachable({ id: ID, name: "Office NAS" });
        await alert.storageReachable({ id: ID, name: "Office NAS" });
        await alert.storageReachable({ id: ID, name: "Office NAS" });
        expect(resolveCondition).toHaveBeenCalledTimes(1);
        expect(resolveCondition).toHaveBeenCalledWith(alert.unreachableCondition(ID));
        // A notice written before it was a condition is closed too.
        expect(updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ type: "storage.unreachable", conditionKey: null })
            })
        );
    });

    it("closes again after the storage went away a second time", async () => {
        outcome = { kind: "gone", address: "192.0.2.10" };
        await alert.reportStorageUnreachable({ id: ID, name: "Office NAS" });
        await alert.storageReachable({ id: ID, name: "Office NAS" });
        alert.storageAnswered(ID);
        await alert.reportStorageUnreachable({ id: ID, name: "Office NAS" });
        await alert.storageReachable({ id: ID, name: "Office NAS" });
        expect(resolveCondition).toHaveBeenCalledTimes(2);
    });
});

/**
 * "Lost or compromised device": one press from another device ends what the
 * lost one has open, forgets remembered browsers, removes the passkeys made on
 * it (never one made from the browser in hand, never the last one an instance
 * requires) and retires every encrypted-chat device but this browser's.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ADA = "11111111-1111-4111-8111-111111111111";
const LOST_UA = "Mozilla/5.0 (Windows NT 10.0) Firefox/140.0";
const HERE_UA = "Mozilla/5.0 (Macintosh) Safari/18.0";

const calls: string[] = [];
let required = false;
let group: { here: boolean; deviceKeys: string[] } | null = { here: false, deviceKeys: [] };
let passkeys: { id: string; credentialID: string; userAgent: string; disabledAt?: Date | null }[] =
    [];
const retired: string[] = [];
const deletedLocks: string[][] = [];

vi.mock("@polaris/db", () => ({
    prisma: {
        session: {
            findFirst: async ({ where }: { where: { id: string } }) =>
                where.id === "lone" ? { id: "lone" } : null,
            findMany: async () => [{ userAgent: LOST_UA }, { userAgent: HERE_UA }],
            findUnique: async () => ({ userAgent: HERE_UA })
        },
        passkey: {
            findMany: async ({ where }: { where: { userAgent: { in: string[] } } }) =>
                passkeys
                    .filter((row) => where.userAgent.in.includes(row.userAgent))
                    .map((row) => ({ ...row, disabledAt: row.disabledAt ?? null })),
            count: async ({ where }: { where: { disabledAt?: null } }) =>
                passkeys.filter(
                    (row) => !("disabledAt" in where) || (row.disabledAt ?? null) === null
                ).length,
            deleteMany: ({ where }: { where: { id: { in: string[] } } }) => ({
                count: where.id.in.length
            })
        },
        vaultPasskey: { deleteMany: () => ({ count: 0 }) },
        chatAccountKey: {
            updateMany: async () => (calls.push("rotation-requested"), { count: 1 })
        },
        chatAccountKeyLock: {
            deleteMany: ({ where }: { where: { lockId: { in: string[] } } }) => {
                deletedLocks.push(where.lockId.in);
                return { count: where.lockId.in.length };
            }
        },
        mlsDevice: {
            findMany: async ({ where }: { where: { device?: { not: string } } }) =>
                ["phone", "laptop", "here"]
                    .filter((device) => device !== where.device?.not)
                    .map((device) => ({ device }))
        },
        $transaction: async (operations: Promise<unknown>[]) => Promise.all(operations)
    }
}));
const audits: { metadata?: Record<string, unknown> }[] = [];
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: { metadata?: Record<string, unknown> }) =>
        void (calls.push("audit"), audits.push(event))
}));
vi.mock("@polaris/auth", () => ({ revokeTrustedDevices: async () => (calls.push("trusted"), 2) }));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: async () => void calls.push("notify") }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));
vi.mock("@/lib/chat/e2ee/mls-delivery", () => ({
    retireDevice: async (_: string, device: string) => void retired.push(device)
}));
vi.mock("@/lib/instance-security", () => ({ phishingResistantRequiredFor: async () => required }));
vi.mock("@/lib/device-sessions/device-block", () => ({
    resolveDeviceGroup: async () =>
        group
            ? {
                  group,
                  targets: {
                      deviceKeys: group.deviceKeys,
                      sessionIds: ["a", "b"],
                      deviceSessionIds: [],
                      extensionIds: []
                  }
              }
            : null,
    blockDevice: async () => (calls.push("block"), 3),
    signOutDevice: async () => (calls.push("signOut"), 2)
}));
const REACHED = { browserMarks: ["b"], machineMarks: [] };
const marksAsked: unknown[] = [];
const othersAsked: unknown[] = [];
const orgsAsked: unknown[] = [];
let reachFails = false;
vi.mock("@/lib/device-sessions/compromised-reach", () => ({
    lostDeviceMarks: async (...args: unknown[]) => (
        marksAsked.push(args),
        calls.push("marks"),
        REACHED
    ),
    signOutOtherAccounts: async (...args: unknown[]) => {
        othersAsked.push(args);
        calls.push("others");
        if (reachFails) throw new Error("fixture: database unavailable");
        return { accounts: 1, sessions: 2 };
    },
    reachOrganizations: async (...args: unknown[]) => (
        orgsAsked.push(args),
        calls.push("orgs"),
        {
            orgsNotified: 1,
            orgTokens: [
                {
                    id: "t",
                    name: "Deploy",
                    prefix: "plk_x",
                    projectId: "p",
                    projectName: "Site",
                    orgName: "Fixture Org"
                }
            ],
            orgSecrets: [{ projectId: "p", projectName: "Site", orgName: "Fixture Org", count: 3 }]
        }
    ),
    openShareLinks: async () => (calls.push("shares"), 4)
}));

const { reportCompromisedDevice } = await import("@/lib/device-sessions/compromised-device");

const base = {
    userId: ADA,
    currentSessionId: "current",
    label: "Laptop",
    os: null,
    removePasskeys: true
};

beforeEach(() => {
    calls.length = 0;
    retired.length = 0;
    deletedLocks.length = 0;
    required = false;
    reachFails = false;
    group = { here: false, deviceKeys: [] };
    passkeys = [
        { id: "p1", credentialID: "cred-lost", userAgent: LOST_UA },
        { id: "p2", credentialID: "cred-here", userAgent: HERE_UA }
    ];
});

describe("reportCompromisedDevice", () => {
    it("signs out, forgets browsers, removes only the lost device's passkey and keeps this browser's chat device", async () => {
        const outcome = await reportCompromisedDevice({
            ...base,
            target: { key: "row:a" },
            keepSealedDevice: "here"
        });
        expect(outcome).toEqual({
            signedOut: 2,
            blocked: false,
            trustedForgotten: 2,
            passkeysRemoved: 1,
            passkeysKept: 0,
            sealedRetired: 2,
            otherAccounts: 1,
            otherSessions: 2,
            orgsNotified: 1,
            orgTokens: [
                {
                    id: "t",
                    name: "Deploy",
                    prefix: "plk_x",
                    projectId: "p",
                    projectName: "Site",
                    orgName: "Fixture Org"
                }
            ],
            orgSecrets: [{ projectId: "p", projectName: "Site", orgName: "Fixture Org", count: 3 }],
            shareLinks: 4
        });
        expect(deletedLocks).toEqual([["cred-lost"]]);
        expect(retired).toEqual(["phone", "laptop"]);
        // The marks are read before the device's sessions (and their state) go.
        expect(calls).toEqual([
            "marks",
            "signOut",
            "trusted",
            "rotation-requested",
            "others",
            "orgs",
            "shares",
            "audit",
            "notify"
        ]);
        expect(marksAsked.at(-1)).toEqual([
            ADA,
            "current",
            expect.objectContaining({ sessionIds: ["a", "b"] })
        ]);
        expect(othersAsked.at(-1)).toEqual([ADA, REACHED]);
        // The reporter's audit keeps counts, never token or project names.
        expect(audits.at(-1)?.metadata).toMatchObject({
            otherAccounts: 1,
            otherSessions: 2,
            orgTokens: 1,
            orgSecrets: 3
        });
    });

    it("tells the organizations only when the press ended something on the device", async () => {
        await reportCompromisedDevice({
            ...base,
            target: { key: "row:a" },
            keepSealedDevice: null
        });
        expect(orgsAsked.at(-1)).toEqual([ADA, { tell: true }]);
    });

    it("still audits and notifies the reporter when reaching past the account fails", async () => {
        reachFails = true;
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const outcome = await reportCompromisedDevice({
            ...base,
            target: { key: "row:a" },
            keepSealedDevice: null
        });
        error.mockRestore();
        expect(outcome).toMatchObject({
            signedOut: 2,
            otherAccounts: 0,
            otherSessions: 0,
            orgsNotified: 1
        });
        expect(calls.slice(-2)).toEqual(["audit", "notify"]);
    });

    it("blocks a device that identifies itself with a device key", async () => {
        group = { here: false, deviceKeys: ["k".repeat(64)] };
        const outcome = await reportCompromisedDevice({
            ...base,
            target: { key: "k".repeat(64) },
            keepSealedDevice: null
        });
        expect(outcome?.blocked).toBe(true);
        expect(calls.slice(0, 2)).toEqual(["marks", "block"]);
        expect(retired).toEqual(["phone", "laptop", "here"]);
    });

    it("refuses the device in hand, an unknown group and the current session", async () => {
        group = { here: true, deviceKeys: [] };
        expect(
            await reportCompromisedDevice({
                ...base,
                target: { key: "row:a" },
                keepSealedDevice: null
            })
        ).toBeNull();
        group = null;
        expect(
            await reportCompromisedDevice({
                ...base,
                target: { key: "row:a" },
                keepSealedDevice: null
            })
        ).toBeNull();
        expect(
            await reportCompromisedDevice({
                ...base,
                target: { sessionId: "current" },
                keepSealedDevice: null
            })
        ).toBeNull();
        expect(calls).toEqual([]);
        expect(retired).toEqual([]);
    });

    it("keeps the last passkey an instance requires", async () => {
        required = true;
        passkeys = [{ id: "p1", credentialID: "cred-lost", userAgent: LOST_UA }];
        const outcome = await reportCompromisedDevice({
            ...base,
            target: { sessionId: "lone" },
            keepSealedDevice: "here"
        });
        expect(outcome).toMatchObject({ passkeysRemoved: 0, passkeysKept: 1 });
        expect(deletedLocks).toEqual([]);
    });

    it("keeps an enabled passkey when the only other one is turned off", async () => {
        required = true;
        passkeys = [
            { id: "p1", credentialID: "cred-lost", userAgent: LOST_UA },
            { id: "p2", credentialID: "cred-off", userAgent: HERE_UA, disabledAt: new Date() }
        ];
        const outcome = await reportCompromisedDevice({
            ...base,
            target: { sessionId: "lone" },
            keepSealedDevice: "here"
        });
        expect(outcome).toMatchObject({ passkeysRemoved: 0, passkeysKept: 1 });
        expect(deletedLocks).toEqual([]);
    });

    it("leaves passkeys alone when asked to", async () => {
        const outcome = await reportCompromisedDevice({
            ...base,
            removePasskeys: false,
            target: { key: "row:a" },
            keepSealedDevice: "here"
        });
        expect(outcome?.passkeysRemoved).toBe(0);
        expect(deletedLocks).toEqual([]);
    });
});

/**
 * Account > Sessions, a page of devices at a time.
 *
 * Only the whole list's first page writes the devices on record; a search, a
 * cut or a later page reads, and loads only the rows on record against the
 * devices it shows. Every session a page lists carries the device it was
 * placed on, even when it was read before that placement was written.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ADA = "11111111-1111-4111-8111-111111111111";
const HERE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LAPTOP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const SEEN = new Date("2026-10-04T10:00:00Z");

interface Row {
    [key: string]: unknown;
}

const calls = {
    sync: [] as Row[][],
    sessions: [] as (readonly string[] | undefined)[],
    extensions: [] as unknown[],
    deviceSessions: [] as unknown[],
    clients: [] as unknown[]
};
const DESK = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
let proofs: Row[] = [];
let states: Row[] = [];
let risks: Row[] = [];
let joined: Row[] = [];
const others: Row[] = [
    { id: DESK, os: "Windows", browsers: " chrome edge ", label: "DESK-01" },
    { id: LAPTOP, os: "macOS", browsers: " firefox ", label: null }
];

function session(id: string): Row {
    return {
        id,
        current: id === HERE,
        approval: "approved",
        os: "macOS",
        browser: "Firefox",
        deviceName: null,
        ip: "203.0.113.4",
        country: "ES",
        createdAt: SEEN.toISOString(),
        lastSeenAt: SEEN.toISOString(),
        deviceKey: null,
        deviceId: null
    };
}

vi.mock("@polaris/db", () => ({
    prisma: {
        sessionState: {
            findMany: async ({ select }: { select: Row }) =>
                "browserMark" in select
                    ? states
                    : states.map((state) => ({ sessionId: state["sessionId"] })),
            findFirst: async ({ where }: { where: Row }) =>
                states.find((state) => state["sessionId"] === where["sessionId"]) ?? null
        },
        sessionDeviceProof: {
            findMany: async ({ where }: { where: Row }) =>
                "kind" in where
                    ? proofs.filter(
                          (proof) =>
                              where["userId"] === ADA &&
                              (where["value"] as { in: string[] }).in.includes(
                                  proof["value"] as string
                              )
                      )
                    : proofs,
            groupBy: async ({ where }: { where: Row }) =>
                joined.filter((row) =>
                    (where["deviceId"] as { in: string[] }).in.includes(row["deviceId"] as string)
                )
        },
        sessionRisk: {
            findMany: async ({ where }: { where: Row }) =>
                risks.filter(
                    (risk) =>
                        where["userId"] === ADA &&
                        (where["sessionId"] as { in: string[] }).in.includes(
                            risk["sessionId"] as string
                        ) &&
                        risk["recognizedMark"] !== null &&
                        (risk["recognitionScore"] as number) >=
                            (where["recognitionScore"] as { gte: number }).gte
                )
        },
        sessionDevice: {
            findMany: async ({ where }: { where: Row }) =>
                "id" in where && typeof where["id"] === "object" && "in" in (where["id"] as Row)
                    ? others.filter(
                          (device) =>
                              where["userId"] === ADA &&
                              (where["id"] as { in: string[] }).in.includes(device["id"] as string)
                      )
                    : [
                          {
                              id: LAPTOP,
                              label: null,
                              customLabel: null,
                              customLabelAt: null,
                              os: "macOS",
                              osVersion: null,
                              browsers: " firefox ",
                              apps: " browser ",
                              facts: {},
                              firstSeenAt: SEEN,
                              lastSeenAt: SEEN,
                              proofs: [{ kind: "browser" }]
                          }
                      ]
        },
        sessionDeviceAddress: {
            findMany: async () => [],
            groupBy: async () => []
        }
    }
}));
vi.mock("@/lib/db-like", () => ({
    like: (term: string) => ({ contains: term }),
    sameText: (term: string) => ({ equals: term })
}));
vi.mock("@/lib/session-directory", () => ({
    listUserSessions: async (_userId: string, _current: string, only?: readonly string[]) => {
        calls.sessions.push(only);
        return [HERE, OTHER].filter((id) => !only || only.includes(id)).map(session);
    }
}));
vi.mock("@/lib/extension/sessions", () => ({
    listExtensionSessions: async (_userId: string, only?: unknown) => {
        calls.extensions.push(only);
        return [];
    }
}));
vi.mock("@/lib/device-sessions/sessions", () => ({
    listDeviceSessions: async (_userId: string, _now: unknown, only?: unknown) => {
        calls.deviceSessions.push(only);
        return [];
    }
}));
vi.mock("@/lib/vault/devices", () => ({
    listVaultClients: async (_userId: string, only?: unknown) => {
        calls.clients.push(only);
        return [];
    }
}));
vi.mock("@/lib/device-sessions/device-registry", () => ({
    syncAccountDevices: async (_userId: string, rows: Row[]) => {
        calls.sync.push(rows);
        return new Map(rows.map((row) => [row["id"] as string, LAPTOP]));
    }
}));

const { sessionDevicesPage } = await import("@/lib/account-lists/session-devices");
const { SESSION_DEVICE_FILTER_ALL, sessionDeviceListSchema } =
    await import("@/lib/account-lists/filters");
const { encodeCursor } = await import("@/lib/pagination/cursor");

const user = { id: ADA, sessionId: HERE };
const whole = sessionDeviceListSchema.parse({ query: "", filter: SESSION_DEVICE_FILTER_ALL });

beforeEach(() => {
    calls.sync = [];
    calls.sessions = [];
    calls.extensions = [];
    calls.deviceSessions = [];
    calls.clients = [];
    proofs = [{ kind: "browser", value: "mark-1", deviceId: LAPTOP }];
    risks = [];
    joined = [];
    states = [HERE, OTHER].map((sessionId) => ({
        sessionId,
        deviceId: null,
        browserMark: "mark-1",
        machineMark: null,
        deviceKey: null,
        mobileKeyId: null
    }));
});

describe("sessionDevicesPage", () => {
    it("records the devices on the whole list's first page, and lists every session on its device", async () => {
        const page = await sessionDevicesPage(user, whole, null);
        expect(calls.sync).toHaveLength(1);
        expect(calls.sessions).toEqual([undefined]);
        expect(page.items).toHaveLength(1);
        const [device] = page.items;
        expect(device!.current).toBe(true);
        expect(device!.sessions.map((row) => row.id)).toEqual([HERE, OTHER]);
        expect(device!.sessions.every((row) => row.deviceId === LAPTOP)).toBe(true);
    });

    it("only reads under a search, reading just the rows on the devices it shows", async () => {
        const narrowed = sessionDeviceListSchema.parse({
            query: "firefox",
            filter: SESSION_DEVICE_FILTER_ALL
        });
        const page = await sessionDevicesPage(user, narrowed, null);
        expect(calls.sync).toHaveLength(0);
        expect(calls.sessions).toEqual([[HERE, OTHER]]);
        expect(calls.extensions).toEqual([{ ids: [], deviceKeys: [] }]);
        expect(calls.deviceSessions).toEqual([{ ids: [], deviceKeys: [] }]);
        expect(calls.clients).toEqual([[]]);
        expect(page.items[0]!.current).toBe(true);
        expect(page.items[0]!.sessions.every((row) => row.deviceId === LAPTOP)).toBe(true);
    });

    it("only reads under a cut", async () => {
        const cut = sessionDeviceListSchema.parse({
            query: "",
            filter: { ...SESSION_DEVICE_FILTER_ALL, app: "browser" }
        });
        await sessionDevicesPage(user, cut, null);
        expect(calls.sync).toHaveLength(0);
    });

    it("only reads on a later page", async () => {
        const first = await sessionDevicesPage(user, whole, null);
        expect(first.next).toBeNull();
        calls.sync = [];
        calls.sessions = [];
        const page = await sessionDevicesPage(user, whole, encodeCursor({ at: SEEN, id: OTHER }));
        expect(calls.sync).toHaveLength(0);
        expect(calls.sessions).toEqual([[HERE, OTHER]]);
        expect(page.items[0]!.sessions.map((row) => row.deviceId)).toEqual([LAPTOP, LAPTOP]);
    });

    it("shows when the account last joined another device into this one, and nothing when it never did", async () => {
        const unjoined = await sessionDevicesPage(user, whole, null);
        expect(unjoined.items[0]!.joinedByUserAt).toBeNull();

        const AT = new Date("2026-10-05T08:00:00Z");
        joined = [{ deviceId: LAPTOP, _max: { joinedByUserAt: AT } }];
        const page = await sessionDevicesPage(user, whole, null);
        expect(page.items[0]!.joinedByUserAt).toBe(AT.toISOString());
    });
});

describe("sessionDevicesPage lookalikes", () => {
    const risk = (
        sessionId: string,
        recognizedMark: string | null,
        recognitionScore: number
    ): Row => ({
        sessionId,
        recognizedMark,
        recognitionScore
    });

    beforeEach(() => {
        proofs.push({ kind: "browser", value: "mark-desk", deviceId: DESK });
    });

    it("names the other device a session's hardware reads as, with its best score", async () => {
        risks = [risk(OTHER, "mark-desk", 96), risk(HERE, "mark-desk", 90)];
        const page = await sessionDevicesPage(user, whole, null);
        expect(page.items[0]!.lookalike).toEqual({
            os: "Windows",
            browsers: ["chrome", "edge"],
            label: "DESK-01",
            score: 96
        });
    });

    it("leaves out a device recognized as itself", async () => {
        risks = [risk(HERE, "mark-1", 99)];
        const page = await sessionDevicesPage(user, whole, null);
        expect(page.items[0]!.lookalike).toBeNull();
    });

    it("leaves out a score below recognition", async () => {
        risks = [risk(HERE, "mark-desk", 84)];
        const page = await sessionDevicesPage(user, whole, null);
        expect(page.items[0]!.lookalike).toBeNull();
    });

    it("shows nothing for a mark no device of the account holds", async () => {
        risks = [risk(HERE, "mark-elsewhere", 99)];
        const page = await sessionDevicesPage(user, whole, null);
        expect(page.items[0]!.lookalike).toBeNull();
    });
});

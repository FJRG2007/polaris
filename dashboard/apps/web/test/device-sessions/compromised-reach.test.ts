/**
 * A lost device reaches past the account that reported it: the other accounts
 * signed in on the same browser or computer are signed out there and only
 * there, told without being told by whom; the owners and administrators of the
 * reporter's organizations - and only those - are told; tokens and secrets are
 * listed, never revoked or rotated; share links are counted, never removed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const REPORTER = "11111111-1111-4111-8111-111111111111";
const SHARER = "22222222-2222-4222-8222-222222222222";
const ELSEWHERE = "33333333-3333-4333-8333-333333333333";
const UNMARKED = "44444444-4444-4444-8444-444444444444";
const ORG_ADMIN = "55555555-5555-4555-8555-555555555555";
const STRANGER_ADMIN = "66666666-6666-4666-8666-666666666666";
const ORG_MEMBER = "77777777-7777-4777-8777-777777777777";

interface State {
    sessionId: string;
    userId: string;
    deviceKey: string | null;
    browserMark: string | null;
    machineMark: string | null;
}

let states: State[] = [];
let sessions: { id: string; userId: string }[] = [];
const auditRows: { actorId: string; action: string; metadata: string }[] = [];
const notices: { userId: string; event: string; title: string; body: string; href: string }[] = [];
const orgAudits: { actorId?: string; action?: string; orgId?: string; at: Date }[] = [];
const scheduled: Promise<unknown>[] = [];
let clock = new Date("2026-01-01T12:00:00Z");

type Where = Record<string, unknown>;

/** The handful of Prisma filters these queries use, applied to one row. */
function matches(row: Record<string, unknown>, where: Where): boolean {
    return Object.entries(where).every(([key, condition]) => {
        if (key === "OR") return (condition as Where[]).some((part) => matches(row, part));
        const value = row[key];
        if (condition !== null && typeof condition === "object") {
            const c = condition as { in?: unknown[]; not?: unknown };
            if (c.in) return c.in.includes(value);
            if ("not" in c) return value !== c.not;
        }
        return value === condition;
    });
}

const ORGS = [
    { id: "org-a", name: "Fixture Org A", slug: "fixture-a", ownerId: ORG_ADMIN },
    { id: "org-b", name: "Fixture Org B", slug: "fixture-b", ownerId: REPORTER },
    { id: "org-c", name: "Fixture Org C", slug: "fixture-c", ownerId: STRANGER_ADMIN }
];
const MEMBERS = [
    { orgId: "org-a", userId: REPORTER, role: "member" },
    { orgId: "org-a", userId: ORG_MEMBER, role: "member" },
    { orgId: "org-a", userId: ORG_ADMIN, role: "admin" },
    { orgId: "org-c", userId: STRANGER_ADMIN, role: "admin" }
];

const revokes: unknown[] = [];

vi.mock("@polaris/db", () => ({
    prisma: {
        sessionState: {
            findMany: async ({
                where,
                select
            }: {
                where: Where;
                select: Record<string, boolean>;
            }) =>
                states
                    .filter((row) => matches(row as unknown as Record<string, unknown>, where))
                    .map((row) =>
                        Object.fromEntries(
                            Object.keys(select).map((key) => [key, row[key as keyof State]])
                        )
                    ),
            findUnique: async ({ where }: { where: { sessionId: string } }) => {
                const row = states.find((state) => state.sessionId === where.sessionId);
                return row ? { browserMark: row.browserMark, machineMark: row.machineMark } : null;
            }
        },
        session: {
            deleteMany: async ({ where }: { where: Where }) => {
                const gone = sessions.filter((row) => matches(row, where));
                sessions = sessions.filter((row) => !gone.includes(row));
                states = states.filter((state) => !gone.some((row) => row.id === state.sessionId));
                return { count: gone.length };
            }
        },
        auditLog: {
            create: async ({
                data
            }: {
                data: { actorId: string; action: string; metadata: string };
            }) => {
                auditRows.push(data);
                return data;
            },
            findMany: async ({
                where
            }: {
                where: {
                    actorId: string;
                    action: string;
                    orgId: { in: string[] };
                    at: { gte: Date };
                };
            }) =>
                orgAudits
                    .filter(
                        (row) =>
                            row.actorId === where.actorId &&
                            row.action === where.action &&
                            !!row.orgId &&
                            where.orgId.in.includes(row.orgId) &&
                            row.at >= where.at.gte
                    )
                    .map((row) => ({ orgId: row.orgId }))
        },
        organizationMember: {
            findMany: async ({ where }: { where: Where }) => {
                if ("orgId" in where) return MEMBERS.filter((row) => matches(row, where));
                return MEMBERS.filter((row) => row.userId === where.userId).map((row) => ({
                    org: ORGS.find((org) => org.id === row.orgId)
                }));
            }
        },
        organization: {
            findMany: async ({ where }: { where: Where }) =>
                ORGS.filter((org) => matches(org, where))
        },
        user: {
            findUnique: async () => ({ name: "Fixture Reporter", email: "reporter@example.test" })
        },
        apiKey: {
            findMany: async () => [
                {
                    id: "k1",
                    name: "Deploy token",
                    prefix: "plk_a",
                    project: { id: "p1", name: "Fixture Site", orgId: "org-a" }
                }
            ],
            updateMany: async (args: unknown) => (revokes.push(args), { count: 0 })
        },
        project: { findMany: async () => [{ id: "p1", name: "Fixture Site", orgId: "org-a" }] },
        environment: { findMany: async () => [{ id: "e1", projectId: "p1" }] },
        application: { findMany: async () => [{ id: "a1", environmentId: "e1" }] },
        envVar: {
            findMany: async () => [{ scopeId: "e1" }, { scopeId: "a1" }, { scopeId: "a1" }]
        },
        share: {
            count: async () => 2,
            deleteMany: async (args: unknown) => (revokes.push(args), { count: 0 })
        }
    }
}));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: { actorId?: string; action?: string; orgId?: string }) =>
        void orgAudits.push({ ...event, at: clock })
}));
vi.mock("next/server", () => ({
    after: (task: () => unknown) =>
        void scheduled.push(new Promise((settle) => setTimeout(settle, 0)).then(task))
}));

/** Run what the response left for after it. */
async function drain(): Promise<void> {
    while (scheduled.length > 0) await Promise.all(scheduled.splice(0));
}
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: async () => (key: string, values?: Record<string, unknown>) =>
        `${key}${values ? JSON.stringify(values) : ""}`
}));
vi.mock("@/lib/notifications/dispatch", () => ({
    notify: async (input: {
        userId: string;
        event: string;
        title: string;
        body: string;
        href: string;
    }) => void notices.push(input)
}));

const reach = await import("@/lib/device-sessions/compromised-reach");

/** The reporter's laptop (lost) and phone (in hand), and three other accounts. */
function seed(): void {
    states = [
        {
            sessionId: "r-lost",
            userId: REPORTER,
            deviceKey: null,
            browserMark: "B-lost",
            machineMark: null
        },
        {
            sessionId: "r-desktop",
            userId: REPORTER,
            deviceKey: "K",
            browserMark: null,
            machineMark: "M-lost"
        },
        {
            sessionId: "r-here",
            userId: REPORTER,
            deviceKey: null,
            browserMark: "B-here",
            machineMark: null
        },
        // Another account in the same browser of the lost laptop, and in its desktop app.
        {
            sessionId: "s-browser",
            userId: SHARER,
            deviceKey: null,
            browserMark: "B-lost",
            machineMark: null
        },
        {
            sessionId: "s-desktop",
            userId: SHARER,
            deviceKey: "K-other",
            browserMark: null,
            machineMark: "M-lost"
        },
        // The same account on a different device: untouched.
        {
            sessionId: "s-phone",
            userId: SHARER,
            deviceKey: null,
            browserMark: "B-phone",
            machineMark: null
        },
        // An account whose only session is elsewhere, and one never seen since marks were kept.
        {
            sessionId: "e-1",
            userId: ELSEWHERE,
            deviceKey: null,
            browserMark: "B-elsewhere",
            machineMark: null
        },
        {
            sessionId: "u-1",
            userId: UNMARKED,
            deviceKey: null,
            browserMark: null,
            machineMark: null
        },
        // An account sharing the browser the press is made from: never reached.
        {
            sessionId: "h-1",
            userId: ELSEWHERE,
            deviceKey: null,
            browserMark: "B-here",
            machineMark: null
        }
    ];
    sessions = states.map((state) => ({ id: state.sessionId, userId: state.userId }));
}

beforeEach(() => {
    seed();
    auditRows.length = 0;
    notices.length = 0;
    orgAudits.length = 0;
    revokes.length = 0;
    scheduled.length = 0;
    clock = new Date("2026-01-01T12:00:00Z");
});

describe("lostDeviceMarks", () => {
    it("reads the lost device's browser and machine marks, by session and by device key", async () => {
        const marks = await reach.lostDeviceMarks(REPORTER, "r-here", {
            sessionIds: ["r-lost"],
            deviceKeys: ["K"]
        });
        expect(marks).toEqual({ browserMarks: ["B-lost"], machineMarks: ["M-lost"] });
    });

    it("drops a mark the browser in hand carries", async () => {
        states.push({
            sessionId: "r-twin",
            userId: REPORTER,
            deviceKey: null,
            browserMark: "B-here",
            machineMark: null
        });
        const marks = await reach.lostDeviceMarks(REPORTER, "r-here", {
            sessionIds: ["r-twin", "r-lost"],
            deviceKeys: []
        });
        expect(marks.browserMarks).toEqual(["B-lost"]);
    });

    it("never reads another account's rows, and nothing for an empty device", async () => {
        expect(
            await reach.lostDeviceMarks(REPORTER, "r-here", {
                sessionIds: ["s-browser"],
                deviceKeys: []
            })
        ).toEqual({
            browserMarks: [],
            machineMarks: []
        });
        expect(
            await reach.lostDeviceMarks(REPORTER, "r-here", { sessionIds: [], deviceKeys: [] })
        ).toEqual({
            browserMarks: [],
            machineMarks: []
        });
    });
});

describe("signOutOtherAccounts", () => {
    it("ends only the other accounts' sessions on that device", async () => {
        const result = await reach.signOutOtherAccounts(REPORTER, {
            browserMarks: ["B-lost"],
            machineMarks: ["M-lost"]
        });
        expect(result).toEqual({ accounts: 1, sessions: 2 });
        const left = sessions.map((row) => row.id).sort();
        // The sharer's phone, the account elsewhere, the unmarked one, the reporter's own rows (signed out by the
        // reporter's own flow, not here) and the browser in hand all stay.
        expect(left).toEqual(["e-1", "h-1", "r-desktop", "r-here", "r-lost", "s-phone", "u-1"]);
    });

    it("tells the account why, never who, and audits on its side without the reporter", async () => {
        await reach.signOutOtherAccounts(REPORTER, { browserMarks: ["B-lost"], machineMarks: [] });
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({
            userId: SHARER,
            event: "account.session.sharedDevice",
            href: "/account/sessions"
        });
        const said = JSON.stringify(notices[0]);
        expect(said).not.toContain(REPORTER);
        expect(said).not.toContain("Fixture Reporter");
        expect(said).not.toContain("reporter@example.test");
        expect(auditRows).toEqual([
            {
                actorId: SHARER,
                action: "account.session.shared-device-lost",
                metadata: JSON.stringify({ count: 1 })
            }
        ]);
    });

    it("reaches nobody when the device carries no marks", async () => {
        expect(
            await reach.signOutOtherAccounts(REPORTER, { browserMarks: [], machineMarks: [] })
        ).toEqual({
            accounts: 0,
            sessions: 0
        });
        expect(sessions).toHaveLength(states.length);
        expect(notices).toEqual([]);
    });

    it("never signs the reporter out through a mark it shares with its own rows", async () => {
        await reach.signOutOtherAccounts(REPORTER, { browserMarks: ["B-lost"], machineMarks: [] });
        expect(sessions.some((row) => row.id === "r-lost")).toBe(true);
    });
});

describe("reachOrganizations", () => {
    it("tells the owners and admins of the reporter's organizations only, naming the member to them", async () => {
        const result = await reach.reachOrganizations(REPORTER, { now: clock });
        expect(result.orgsNotified).toBe(1);
        expect(notices).toEqual([]);
        await drain();
        const told = notices.map((notice) => notice.userId);
        expect(told).toEqual([ORG_ADMIN]);
        expect(told).not.toContain(STRANGER_ADMIN);
        expect(told).not.toContain(ORG_MEMBER);
        expect(told).not.toContain(REPORTER);
        expect(notices[0]).toMatchObject({
            event: "org.member.deviceLost",
            href: "/account/organizations/fixture-a/people"
        });
        expect(notices[0].body).toContain("Fixture Reporter");
        // Both organizations the reporter is in get an entry in their history; the stranger's does not.
        expect(orgAudits.map((event) => event.orgId).sort()).toEqual(["org-a", "org-b"]);
    });

    it("tells an organization once a day per member, however often the press is made", async () => {
        await reach.reachOrganizations(REPORTER, { now: clock });
        await drain();
        expect(notices).toHaveLength(1);

        clock = new Date(clock.getTime() + 60 * 60 * 1000);
        const again = await reach.reachOrganizations(REPORTER, { now: clock });
        await drain();
        expect(again.orgsNotified).toBe(0);
        expect(notices).toHaveLength(1);
        expect(orgAudits).toHaveLength(2);

        clock = new Date(clock.getTime() + 24 * 60 * 60 * 1000);
        const nextDay = await reach.reachOrganizations(REPORTER, { now: clock });
        await drain();
        expect(nextDay.orgsNotified).toBe(1);
        expect(notices).toHaveLength(2);
    });

    it("tells nobody and writes no history when the press ended nothing, still listing what to review", async () => {
        const result = await reach.reachOrganizations(REPORTER, { tell: false });
        await drain();
        expect(result.orgsNotified).toBe(0);
        expect(notices).toEqual([]);
        expect(orgAudits).toEqual([]);
        expect(result.orgTokens).toHaveLength(1);
    });

    it("lists tokens and readable secrets for review, revoking and rotating nothing", async () => {
        const result = await reach.reachOrganizations(REPORTER);
        expect(result.orgTokens).toEqual([
            {
                id: "k1",
                name: "Deploy token",
                prefix: "plk_a",
                projectId: "p1",
                projectName: "Fixture Site",
                orgName: "Fixture Org A"
            }
        ]);
        expect(result.orgSecrets).toEqual([
            { projectId: "p1", projectName: "Fixture Site", orgName: "Fixture Org A", count: 3 }
        ]);
        expect(revokes).toEqual([]);
    });
});

describe("openShareLinks", () => {
    it("counts the open links and removes none", async () => {
        expect(await reach.openShareLinks(REPORTER)).toBe(2);
        expect(revokes).toEqual([]);
    });
});

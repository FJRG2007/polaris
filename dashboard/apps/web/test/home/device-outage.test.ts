/**
 * A device that stops answering is said once, and once when it is back.
 *
 * With the waits that keep a flapping plug from ringing, a whole place going
 * quiet as one notice, and nothing said about a television switched off. Also
 * the connection banner's two companions: a dismissal that survives until the
 * connection works, and an emptied failing connection retired.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    name: string;
    placeId: string | null;
    accountId: string;
    online: boolean;
    goneAt: Date | null;
    offlineSince: Date | null;
    offlineReportedAt: Date | null;
    backSince: Date | null;
}
interface Account {
    id: string;
    connection: string;
    status: string;
    createdAt: Date;
}

const notified: { title: string; body: string }[] = [];
const marks = new Map<string, string>();
let rows: Row[] = [];
let accounts: Account[] = [];
let muted = false;

/** The part of a Prisma `where` these queries use. */
function matches(row: object, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(([key, want]) => {
        const have = (row as Record<string, unknown>)[key];
        if (key === "installedAppId") return true;
        if (key === "OR")
            return (want as Record<string, unknown>[]).some((each) => matches(row, each));
        if (want && typeof want === "object") {
            const op = want as { not?: unknown; in?: unknown[]; notIn?: unknown[] };
            if ("not" in op) return have !== op.not;
            if (op.in) return op.in.includes(have);
            if (op.notIn) return !op.notIn.includes(have);
        }
        return have === want;
    });
}

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test-key" }) }));
vi.mock("@polaris/app-host", () => ({
    host: {
        // Nobody here is under an access limit.
        resourceScopes: { scopeFor: async () => null },
        notificationsPreferences: { ruleFor: async () => ({ inapp: !muted, email: false }) },
        notificationsDispatch: {
            notify: async (input: { title: string; body: string }) => {
                notified.push(input);
            }
        },
        i18nLocaleService: { getUserLocale: async () => "en-US" }
    }
}));
vi.mock("@polaris/core", async (original) => ({
    ...(await original<typeof import("@polaris/core")>()),
    isMuted: () => muted
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        installedApp: { findFirst: async () => ({ ownerId: "owner-1" }) },
        place: { findMany: async () => [{ id: "studio", name: "Studio" }] },
        placeDevice: {
            findMany: async ({ where }: { where: Record<string, unknown> }) =>
                rows.filter((row) => matches(row, where)).map((row) => ({ ...row })),
            count: async ({ where }: { where: Record<string, unknown> }) =>
                rows.filter((row) => matches(row, where)).length,
            updateMany: async (args: { where: Record<string, unknown>; data: Partial<Row> }) => {
                const hit = rows.filter((row) => matches(row, args.where));
                for (const row of hit) Object.assign(row, args.data);
                return { count: hit.length };
            }
        },
        placeDeviceAccount: {
            findMany: async () =>
                accounts.map((account) => ({
                    ...account,
                    _count: {
                        devices: rows.filter((row) => row.accountId === account.id).length
                    }
                })),
            findFirst: async ({ where }: { where: { id: string } }) =>
                accounts.find((account) => account.id === where.id) ?? null,
            updateMany: async (args: {
                where: Record<string, unknown>;
                data: Partial<Account>;
            }) => {
                const hit = accounts.filter((account) => matches(account, args.where));
                for (const account of hit) Object.assign(account, args.data);
                return { count: hit.length };
            }
        },
        userBadgeSeen: {
            upsert: async ({ create }: { create: { key: string; mark: string } }) => {
                marks.set(create.key, create.mark);
            },
            findMany: async () => [...marks].map(([key, mark]) => ({ key, mark })),
            deleteMany: async ({ where }: { where: { key: string } }) => {
                marks.delete(where.key);
            }
        }
    }
}));

const outage = await import("@polaris-app/places/src/lib/device-outage");
const dismissals = await import("@polaris-app/places/src/lib/account-dismissals");
const { markSynced } = await import("@polaris-app/places/src/lib/device-accounts");
const { retireSuperseded } = await import("@polaris-app/places/src/lib/device-handover");

const START = new Date("2026-12-25T12:00:00Z").getTime();
const at = (minutes: number) => new Date(START + minutes * 60_000);
const check = (minutes: number) => outage.checkDevices("install", at(minutes));

function device(id: string, over: Partial<Row> = {}): Row {
    return {
        id,
        name: id,
        placeId: "studio",
        accountId: "gree",
        online: true,
        goneAt: null,
        offlineSince: null,
        offlineReportedAt: null,
        backSince: null,
        ...over
    };
}

beforeEach(() => {
    notified.length = 0;
    marks.clear();
    muted = false;
    accounts = [{ id: "gree", connection: "gree-local", status: "ok", createdAt: at(0) }];
    rows = [device("Air"), device("Lamp")];
});

describe("a device that stops answering", () => {
    it("is said once, after the grace, and once when it has been back a while", async () => {
        rows[0]!.online = false;
        await check(0);
        await check(9);
        expect(notified).toHaveLength(0);
        await check(10);
        await check(11);
        expect(notified.map((each) => each.title)).toEqual(["Air stopped answering"]);
        rows[0]!.online = true;
        await check(20);
        await check(25);
        await check(26);
        expect(notified.map((each) => each.title)).toEqual([
            "Air stopped answering",
            "Air is answering again"
        ]);
    });

    it("says nothing more while it drops on and off", async () => {
        for (let minute = 0; minute <= 60; minute += 2) {
            rows[0]!.online = minute >= 12 && minute % 4 === 0;
            await check(minute);
        }
        expect(notified).toHaveLength(1);
    });

    it("says one sentence for a place that went quiet at once", async () => {
        for (const row of rows) row.online = false;
        await check(0);
        await check(10);
        expect(notified).toEqual([
            expect.objectContaining({
                title: "Every device at Studio stopped answering",
                body: "Not answering: Air, Lamp"
            })
        ]);
    });

    it("counts a device of an account that cannot be reached", async () => {
        accounts[0]!.status = "unreachable";
        rows = [device("Air")];
        await check(0);
        await check(10);
        expect(notified).toHaveLength(1);
    });

    it("says nothing about a television that was switched off, or when muted", async () => {
        accounts = [{ id: "gree", connection: "androidtv", status: "ok", createdAt: at(0) }];
        rows = [device("TV", { online: false })];
        await check(0);
        await check(10);
        accounts[0]!.connection = "gree-local";
        muted = true;
        await check(20);
        await check(30);
        expect(notified).toHaveLength(0);
    });
});

describe("a dismissed connection banner", () => {
    it("stays dismissed at the same status and is forgotten once it works", async () => {
        accounts[0]!.status = "unreachable";
        await dismissals.dismissBanner("owner-1", "install", "gree");
        expect(await dismissals.bannerDismissals("owner-1")).toEqual({ gree: "unreachable" });
        await markSynced("gree");
        expect(await dismissals.bannerDismissals("owner-1")).toEqual({});
    });
});

describe("a failing connection nothing depends on", () => {
    const cloud: Account = {
        id: "cloud",
        connection: "tuya-cloud",
        status: "lapsed",
        createdAt: at(0)
    };

    it("is retired once a newer working one holds the devices", async () => {
        accounts = [
            { ...cloud },
            { id: "app", connection: "tuya-app", status: "ok", createdAt: at(1) }
        ];
        rows = [device("Plug", { accountId: "app" })];
        await retireSuperseded("install");
        expect(accounts[0]!.status).toBe("replaced");
    });

    it("is kept while it is the only one", async () => {
        accounts = [{ ...cloud }];
        rows = [];
        await retireSuperseded("install");
        expect(accounts[0]!.status).toBe("lapsed");
    });
});

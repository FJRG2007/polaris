/**
 * Switching a lapsed Tuya cloud project to the Smart Life app's QR sign-in,
 * end to end through the account layer: the code polled until the app says
 * yes, the answer connected, the devices read and taken over.
 *
 * What went wrong before: every answered poll created a connection, so a scan
 * answered while the previous answer was still being written left three Smart
 * Life connections for one app account, the device passed from one to the
 * next, the old project still showing its refusal, and the note above the list
 * reading as a move from the app to itself.
 *
 * The account layer, the sync and the handover run for real against an
 * in-memory stand-in for the tables they touch; only the two Tuya drivers'
 * network calls are replaced, so the identity rule is the real driver's.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const tables: { accounts: Row[]; devices: Row[]; events: Row[] } = {
    accounts: [],
    devices: [],
    events: []
};
let seq = 0;

function same(a: unknown, b: unknown): boolean {
    if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
    return (a ?? null) === (b ?? null);
}

function matches(row: Row, where: Row | undefined): boolean {
    for (const [key, cond] of Object.entries(where ?? {})) {
        if (key === "account" || key === "device") {
            const linked =
                key === "account"
                    ? tables.accounts.find((each) => each.id === row.accountId)
                    : tables.devices.find((each) => each.id === row.deviceId);
            if (!linked || !matches(linked, cond as Row)) return false;
            continue;
        }
        const value = row[key];
        if (cond === null || typeof cond !== "object" || cond instanceof Date) {
            if (!same(value, cond)) return false;
            continue;
        }
        const c = cond as Row;
        if ("in" in c && !(c.in as unknown[]).some((each) => same(each, value))) return false;
        if ("notIn" in c && (c.notIn as unknown[]).some((each) => same(each, value))) return false;
        if ("not" in c && same(value, c.not)) return false;
        if ("gte" in c && !(value instanceof Date && value >= (c.gte as Date))) return false;
        if ("contains" in c && !String(value ?? "").includes(c.contains as string)) return false;
        if ("startsWith" in c && !String(value ?? "").startsWith(c.startsWith as string))
            return false;
    }
    return true;
}

const held = (accountId: unknown) =>
    tables.devices.filter((each) => each.accountId === accountId && !each.goneAt).length;

function account(row: Row): Row {
    return { ...row, _count: { devices: held(row.id) } };
}

function shaped(row: Row): Row {
    return {
        ...row,
        labels: [],
        account: tables.accounts.find((each) => each.id === row.accountId) ?? null,
        device: tables.devices.find((each) => each.id === row.deviceId) ?? null
    };
}

function uniqueDevice(candidate: Row, except?: Row): void {
    const clash = tables.devices.find(
        (each) =>
            each !== except &&
            each.accountId === candidate.accountId &&
            each.externalId === candidate.externalId
    );
    if (clash) throw Object.assign(new Error("fixture: unique device"), { code: "P2002" });
}

function uniqueAccount(candidate: Row, except?: Row): void {
    if (candidate.identityKey == null) return;
    const clash = tables.accounts.find(
        (each) =>
            each !== except &&
            each.installedAppId === candidate.installedAppId &&
            each.connection === candidate.connection &&
            each.identityKey === candidate.identityKey
    );
    if (clash) throw Object.assign(new Error("fixture: unique identity"), { code: "P2002" });
}

const DEVICE_DEFAULTS = {
    zone: null,
    placeId: null,
    roomId: null,
    model: null,
    firmware: null,
    batteryLowPercent: null,
    controllable: true,
    value: null,
    unit: null,
    climate: null,
    air: null,
    light: null,
    appliance: null,
    litter: null,
    switchSettings: null,
    reach: null,
    stateAt: null,
    goneAt: null,
    returnedAt: null
};

/** Yields once, so calls started together interleave the way requests do. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: null },
    prisma: {
        setting: { findUnique: async () => null, deleteMany: async () => ({ count: 0 }) },
        userBadgeSeen: { deleteMany: async () => ({ count: 0 }) },
        placeDeviceAccount: {
            findFirst: async ({ where }: { where: Row }) => {
                const row = tables.accounts.find((each) => matches(each, where));
                return row ? account(row) : null;
            },
            findMany: async ({ where }: { where: Row }) =>
                tables.accounts
                    .filter((row) => matches(row, where))
                    .sort(
                        (a, b) => (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime()
                    )
                    .map(account),
            count: async ({ where }: { where: Row }) =>
                tables.accounts.filter((row) => matches(row, where)).length,
            create: async ({ data }: { data: Row }) => {
                await tick();
                const row = {
                    id: `account-${(seq += 1)}`,
                    statusNote: null,
                    lastSyncedAt: null,
                    identityKey: null,
                    createdAt: new Date(1_000 + seq),
                    updatedAt: new Date(1_000 + seq),
                    ...data
                };
                uniqueAccount(row);
                tables.accounts.push(row);
                return account(row);
            },
            update: async ({ where, data }: { where: Row; data: Row }) => {
                const row = tables.accounts.find((each) => matches(each, where));
                if (!row) throw new Error("fixture: no such account");
                uniqueAccount({ ...row, ...data }, row);
                Object.assign(row, data, { updatedAt: new Date(5_000 + (seq += 1)) });
                return account(row);
            },
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                const rows = tables.accounts.filter((row) => matches(row, where));
                for (const row of rows) {
                    uniqueAccount({ ...row, ...data }, row);
                    Object.assign(row, data);
                }
                return { count: rows.length };
            },
            deleteMany: async ({ where }: { where: Row }) => {
                const before = tables.accounts.length;
                const gone = tables.accounts.filter((row) => matches(row, where)).map((r) => r.id);
                tables.accounts = tables.accounts.filter((row) => !gone.includes(row.id));
                tables.devices = tables.devices.filter((row) => !gone.includes(row.accountId));
                return { count: before - tables.accounts.length };
            }
        },
        placeDevice: {
            count: async ({ where }: { where: Row }) =>
                tables.devices.filter((row) => matches(row, where)).length,
            findMany: async ({ where }: { where: Row }) =>
                tables.devices.filter((row) => matches(row, where)).map(shaped),
            findFirst: async ({ where }: { where: Row }) => {
                const row = tables.devices.find((each) => matches(each, where));
                return row ? shaped(row) : null;
            },
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                const rows = tables.devices.filter((row) => matches(row, where));
                for (const row of rows) {
                    uniqueDevice({ ...row, ...data }, row);
                    Object.assign(row, data);
                }
                return { count: rows.length };
            },
            upsert: async ({
                where,
                update,
                create
            }: {
                where: { accountId_externalId: Row };
                update: Row;
                create: Row;
            }) => {
                const found = tables.devices.find((row) =>
                    matches(row, where.accountId_externalId)
                );
                if (found) return shaped(Object.assign(found, update));
                const row = { ...DEVICE_DEFAULTS, id: `device-${(seq += 1)}`, ...create };
                uniqueDevice(row);
                tables.devices.push(row);
                return shaped(row);
            },
            deleteMany: async ({ where }: { where: Row }) => {
                const before = tables.devices.length;
                tables.devices = tables.devices.filter((row) => !matches(row, where));
                return { count: before - tables.devices.length };
            }
        },
        placeDeviceEvent: {
            create: async ({ data }: { data: Row }) => {
                tables.events.push({ id: `event-${(seq += 1)}`, ...data });
                return data;
            },
            createMany: async () => ({ count: 0 }),
            findMany: async ({ where }: { where: Row }) =>
                tables.events
                    .filter((row) => matches(row, where))
                    .sort((a, b) => (b.at as Date).getTime() - (a.at as Date).getTime())
                    .map(shaped),
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                const rows = tables.events.filter((row) => matches(row, where));
                for (const row of rows) Object.assign(row, data);
                return { count: rows.length };
            }
        }
    }
}));

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test-key" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (plaintext: string) => ({
        ciphertext: Buffer.from(plaintext, "utf8"),
        nonce: Buffer.from("", "utf8"),
        keyId: "key-1"
    }),
    decryptSecret: (blob: { ciphertext: Buffer }) => blob.ciphertext.toString("utf8")
}));
const tellConnectionFailed = vi.fn(async () => undefined);
vi.mock("@polaris-app/places/src/lib/account-alerts", () => ({
    ATTENTION_STATUSES: new Set(["unauthorized", "lapsed"]),
    tellConnectionFailed: (...args: unknown[]) => tellConnectionFailed(...(args as []))
}));
vi.mock("@polaris-app/places/src/lib/device-live", () => ({
    announceDevices: () => undefined,
    announceAccounts: () => undefined,
    hasListeners: () => false
}));
vi.mock("@polaris-app/places/src/lib/litter-alerts", () => ({
    previousLitter: async () => new Map(),
    tellLitter: async () => undefined
}));
vi.mock("@polaris-app/places/src/lib/automation-runtime", () => ({ observePresses: vi.fn(), observeDevices: vi.fn() }));
vi.mock("@polaris/app-host", () => ({
    host: { accessGrants: { dropGrantsFor: vi.fn(async () => undefined) } }
}));

/** What the phone has done with the code on the screen. */
let phone: "showing" | "confirmed" = "showing";
/** The sign-in Tuya hands back once the app confirms: the same answer to every
 *  poll of that code, as Tuya's login result is. */
let answer: Record<string, string> = {};
const listed: string[] = ["bf01"];
const signedOut = vi.fn(async (..._args: unknown[]) => undefined);

function snapshotsFor(ids: readonly string[]) {
    return ids.map((externalId) => ({
        externalId,
        kind: "outlet",
        name: `Smart Plug ${externalId}`,
        model: "",
        firmware: "",
        state: "on",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: true
    }));
}

vi.mock("@polaris-app/places/src/lib/drivers/tuya-app", async (importOriginal) => {
    const real =
        await importOriginal<typeof import("@polaris-app/places/src/lib/drivers/tuya-app")>();
    return {
        ...real,
        tuyaAppDriver: {
            connection: "tuya-app",
            identity: real.tuyaAppDriver.identity,
            pair: {
                start: async () => ({ state: { token: "qr-token" }, qr: "tuyaSmart--qr-token" }),
                poll: async () => {
                    await tick();
                    return phone === "confirmed"
                        ? { done: true, credentials: { ...answer } }
                        : { done: false };
                }
            },
            verify: async () => undefined,
            list: async () => snapshotsFor(listed),
            act: async () => undefined,
            forget: (credentials: unknown) => signedOut(credentials)
        }
    };
});

vi.mock("@polaris-app/places/src/lib/drivers/tuya-cloud", async () => {
    const { DriverError } = await import("@polaris-app/places/src/lib/drivers/contract");
    return {
        TUYA_CLOUD: "tuya-cloud",
        tuyaCloudDriver: {
            connection: "tuya-cloud",
            verify: async () => undefined,
            list: async () => {
                throw new DriverError(
                    "Tuya stopped the cloud project's IoT Core subscription",
                    "lapsed"
                );
            },
            act: async () => undefined
        }
    };
});

const accounts = await import("@polaris-app/places/src/lib/device-accounts");
const devices = await import("@polaris-app/places/src/lib/devices");
const registry = await import("@polaris-app/places/src/lib/device-connections");
const { accountName } = await import("@polaris-app/places/src/lib/account-names");

/** A fresh install per test: the fold runs once per install per process. */
let HOME = "install-home";
let homes = 0;
const CLOUD_LABEL = registry.deviceConnection("tuya-cloud")!.label;
const APP_LABEL = registry.deviceConnection("tuya-app")!.label;

const seal = (fields: Record<string, string>) =>
    JSON.stringify({
        c: Buffer.from(JSON.stringify(fields)).toString("base64"),
        n: "",
        k: "key-1"
    });

function sessionFor(terminalId: string): Record<string, string> {
    return {
        userCode: "user-code",
        accessToken: `access-${terminalId}`,
        refreshToken: `refresh-${terminalId}`,
        uid: "tuya-user-1",
        expiresAt: String(Date.now() + 3_600_000),
        terminalId,
        endpoint: "https://apigw.example.test"
    };
}

function seedAccount(row: Row): Row {
    const full = {
        installedAppId: HOME,
        brand: "Tuya",
        label: "Tuya",
        status: "ok",
        statusNote: null,
        lastSyncedAt: null,
        identityKey: null,
        updatedAt: row.createdAt,
        ...row
    };
    tables.accounts.push(full);
    return full;
}

function seedDevice(id: string, accountId: string, externalId: string, extra: Row = {}): void {
    tables.devices.push({
        ...DEVICE_DEFAULTS,
        id,
        installedAppId: HOME,
        accountId,
        vendor: "tuya",
        kind: "outlet",
        externalId,
        name: "Hall lamp",
        // Named here, over what the source calls it: a row from after the source
        // name was kept.
        sourceName: `Smart Plug ${externalId}`,
        state: "off",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: true,
        createdAt: new Date(0),
        ...extra
    });
}

/** What the dialog's poll does on the server: ask, and connect once answered. */
async function poll(): Promise<string | null> {
    const result = await accounts.pollPairing(
        "tuya-app",
        { userCode: "user-code" },
        {
            token: "qr-token"
        }
    );
    if (!result.done) return null;
    const view = await accounts.connectAccount(HOME, {
        connection: "tuya-app",
        label: "",
        fields: result.credentials
    });
    return view.id;
}

const appAccounts = () => tables.accounts.filter((row) => row.connection === "tuya-app");

beforeEach(() => {
    HOME = `install-home-${(homes += 1)}`;
    tables.accounts = [];
    tables.devices = [];
    tables.events = [];
    phone = "showing";
    answer = sessionFor("terminal-1");
    signedOut.mockClear();
    tellConnectionFailed.mockClear();
    seedAccount({
        id: "cloud",
        connection: "tuya-cloud",
        secret: seal({ accessId: "access-id", accessSecret: "access-secret" }),
        status: "lapsed",
        statusNote: "Tuya stopped the cloud project's IoT Core subscription",
        createdAt: new Date(10)
    });
    seedDevice("lamp", "cloud", "bf01", { name: "Hall lamp", roomId: "room-1" });
    tables.events.push({ id: "e1", deviceId: "lamp", action: "turn-on", at: new Date(20) });
});

describe("switching a lapsed cloud project to the app's QR sign-in", () => {
    it("waits, connects once however many polls answer, and takes the project's devices over", async () => {
        // Waiting for the scan: nothing is created while the phone has not said yes.
        expect(await poll()).toBeNull();
        expect(appAccounts()).toHaveLength(0);

        // The app confirms, and three polls answer together - the interval ticking
        // while the first answer is still being written, a retried request.
        phone = "confirmed";
        const ids = await Promise.all([poll(), poll(), poll()]);
        expect(appAccounts()).toHaveLength(1);
        expect(new Set(ids)).toEqual(new Set([appAccounts()[0]!.id]));
        expect(appAccounts()[0]).toMatchObject({ identityKey: "uid:tuya-user-1", status: "ok" });
        // One answer, one terminal: nothing was signed out from under it.
        expect(signedOut).not.toHaveBeenCalled();

        // Confirming: the devices are read, and the app connection takes them.
        const synced = await devices.syncDevices(HOME);
        expect(synced.failed).toEqual(["cloud"]);
        const app = appAccounts()[0]!;
        expect(tables.devices).toEqual([
            expect.objectContaining({
                id: "lamp",
                accountId: app.id,
                name: "Hall lamp",
                roomId: "room-1"
            })
        ]);
        expect(tables.events.map((event) => [event.deviceId, event.action])).toEqual([
            ["lamp", "turn-on"],
            ["lamp", "moved"]
        ]);

        // The old project is replaced, its refusal cleared, and not asked again.
        expect(tables.accounts.find((row) => row.id === "cloud")).toMatchObject({
            status: "replaced",
            statusNote: null
        });
        tellConnectionFailed.mockClear();
        const again = await devices.syncDevices(HOME);
        expect(again.failed).toEqual([]);
        expect(tellConnectionFailed).not.toHaveBeenCalled();

        // The notes name the cloud project as where the devices came from.
        const views = await accounts.listAccounts(HOME);
        const cloud = views.find((view) => view.id === "cloud")!;
        const appView = views.find((view) => view.id === app.id)!;
        expect(cloud.movedOut).toEqual({ to: APP_LABEL, count: 1 });
        expect(appView.movedIn).toEqual([{ from: CLOUD_LABEL, count: 1 }]);
        expect(accountName(cloud, views)).toBe(CLOUD_LABEL);
        expect(CLOUD_LABEL).not.toBe(APP_LABEL);
    });

    it("scanning again later reuses the connection, with the new sign-in and the old one ended", async () => {
        phone = "confirmed";
        const first = await poll();
        await devices.syncDevices(HOME);

        answer = sessionFor("terminal-2");
        const second = await poll();

        expect(second).toBe(first);
        expect(appAccounts()).toHaveLength(1);
        expect(tables.devices[0]!.accountId).toBe(first);
        expect(signedOut).toHaveBeenCalledTimes(1);
        expect(signedOut).toHaveBeenCalledWith(
            expect.objectContaining({ terminalId: "terminal-1" })
        );
        const stored = JSON.parse(
            Buffer.from(
                (JSON.parse(appAccounts()[0]!.secret as string) as { c: string }).c,
                "base64"
            ).toString("utf8")
        ) as Record<string, string>;
        expect(stored.terminalId).toBe("terminal-2");
    });
});

describe("duplicates made before one account meant one connection", () => {
    function seedTwins(): void {
        // Three Smart Life connections for one app account, made in the same
        // minute; the device passed cloud -> first -> second -> third.
        for (const [id, at] of [
            ["first", 100],
            ["second", 101],
            ["third", 102]
        ] as const) {
            seedAccount({
                id,
                connection: "tuya-app",
                secret: seal(sessionFor("terminal-1")),
                createdAt: new Date(at),
                updatedAt: new Date(at)
            });
        }
        tables.devices[0]!.accountId = "third";
        const now = Date.now();
        tables.events.push(
            {
                id: "m1",
                deviceId: "lamp",
                action: "moved",
                externalId: `moved:cloud:first:${now - 3}`,
                at: new Date(now - 3)
            },
            {
                id: "m2",
                deviceId: "lamp",
                action: "moved",
                externalId: `moved:first:second:${now - 2}`,
                at: new Date(now - 2)
            },
            {
                id: "m3",
                deviceId: "lamp",
                action: "moved",
                externalId: `moved:second:third:${now - 1}`,
                at: new Date(now - 1)
            }
        );
    }

    it("are folded into the one holding the devices, history kept, on the first read", async () => {
        seedTwins();

        const views = await accounts.listAccounts(HOME);

        expect(appAccounts().map((row) => [row.id, row.identityKey])).toEqual([
            ["third", "uid:tuya-user-1"]
        ]);
        expect(tables.devices).toEqual([
            expect.objectContaining({ id: "lamp", accountId: "third", roomId: "room-1" })
        ]);
        expect(tables.events.map((event) => event.id)).toEqual(["e1", "m1", "m2", "m3"]);
        // The note says where the device really came from, never app to app.
        const third = views.find((view) => view.id === "third")!;
        expect(third.movedIn).toEqual([{ from: CLOUD_LABEL, count: 1 }]);
        expect(views.filter((view) => view.connection === "tuya-app")).toHaveLength(1);
    });

    it("is idempotent, and a scan afterwards joins the folded connection", async () => {
        seedTwins();
        await accounts.listAccounts(HOME);
        const after = JSON.stringify(tables);
        await accounts.settleTwins(HOME, true);
        await accounts.settleTwins(HOME, true);
        expect(JSON.stringify(tables)).toBe(after);

        phone = "confirmed";
        expect(await poll()).toBe("third");
        expect(appAccounts()).toHaveLength(1);
    });

    it("keeps a twin that still holds a device the keeper has its own row of", async () => {
        seedTwins();
        seedDevice("lamp-copy", "first", "bf01");

        await accounts.listAccounts(HOME);

        // Nothing is lost: the clash stays where it is, the empty twin goes.
        expect(
            appAccounts()
                .map((row) => row.id)
                .sort()
        ).toEqual(["first", "third"]);
        expect(tables.devices.map((row) => [row.id, row.accountId])).toEqual([
            ["lamp", "third"],
            ["lamp-copy", "first"]
        ]);
    });
});

describe("what a note calls a connection", () => {
    const view = (id: string, connectionLabel: string, label = "Tuya") => ({
        id,
        label,
        connectionLabel
    });

    it("is the way in, and tells two of the same way in apart", () => {
        const cloud = view("cloud", CLOUD_LABEL);
        const a = view("a", APP_LABEL);
        const b = view("b", APP_LABEL, "Office");
        expect(accountName(cloud, [cloud, a])).toBe(CLOUD_LABEL);
        expect(accountName(a, [cloud, a, b])).toBe(`${APP_LABEL} (Tuya)`);
        expect(accountName(b, [cloud, a, b])).toBe(`${APP_LABEL} (Office)`);
        const c = view("c", APP_LABEL);
        expect(accountName(c, [a, c])).toBe(`${APP_LABEL} (2)`);
    });
});

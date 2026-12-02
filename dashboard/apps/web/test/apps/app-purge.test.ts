/**
 * Uninstalling an app with its data leaves nothing of it: for every app this
 * image carries, and one delivered later, the host's records are seeded the way
 * using the app leaves them - its schema, its settings, its update-screen state,
 * its permissions granted in roles, keys, OAuth and CLI sign-ins, its Overview
 * cards - and after `purgeAppFootprint` none of them names the app while every
 * other app's records are exactly as they were. A new place an app can leave
 * something has to be added here and to the purge, or this fails.
 *
 * The database is an in-memory fake; dropping the real schema is not exercised.
 */

import bundled from "@/lib/apps/bundled-apps.generated.json";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, string>;
const tables: Record<string, Row[]> = {};
const settings = new Map<string, string>();
const schemas = new Set<string>();
const statements: string[] = [];

const contains = (row: Row, where: Record<string, { contains: string }>) =>
    Object.entries(where).every(([column, test]) => (row[column] ?? "").includes(test.contains));

function listModel(name: string) {
    return {
        findMany: async ({ where }: { where: Record<string, { contains: string }> }) =>
            (tables[name] ?? []).filter((row) => contains(row, where)).map((row) => ({ ...row })),
        update: async ({ where, data }: { where: { id: string }; data: Row }) => {
            const row = (tables[name] ?? []).find((one) => one.id === where.id);
            if (row) Object.assign(row, data);
        }
    };
}

const prisma = {
    role: listModel("role"),
    orgRole: listModel("orgRole"),
    apiKey: listModel("apiKey"),
    oAuthGrant: listModel("oAuthGrant"),
    oAuthToken: listModel("oAuthToken"),
    oAuthCode: listModel("oAuthCode"),
    cliAuthorization: listModel("cliAuthorization"),
    user: listModel("user"),
    setting: {
        deleteMany: async ({ where }: { where: { key: { startsWith: string } } }) => {
            for (const key of [...settings.keys()]) if (key.startsWith(where.key.startsWith)) settings.delete(key);
        }
    },
    $transaction: async (work: (tx: unknown) => Promise<void>) =>
        work({
            $executeRawUnsafe: async (sql: string) => {
                statements.push(sql);
                const dropped = /^DROP SCHEMA IF EXISTS "([a-z0-9_]+)" CASCADE$/.exec(sql);
                if (dropped) schemas.delete(dropped[1]!);
                return 0;
            }
        })
};
vi.mock("@polaris/db", () => ({ prisma }));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void settings.set(key, value)
}));
vi.mock("@/lib/notifications/operators", () => ({ notifyOperators: vi.fn() }));
vi.mock("@/lib/apps/native-apps", () => ({ isNativeApp: (id: string) => id === "chat" }));
vi.mock("@/lib/overview/prefs-service", () => ({
    updateOverviewPreferences: async (userId: string, change: (current: never) => unknown) => {
        const row = tables.user!.find((one) => one.id === userId)!;
        row.overviewPrefs = JSON.stringify(change(JSON.parse(row.overviewPrefs!) as never));
    }
}));

const { purgeAppFootprint, withoutAppGrants } = await import("@/lib/apps/app-purge");
const { appSchema } = await import("@/lib/app-bundles/migrations");

const apps = [...(bundled as readonly { id: string }[]).map((app) => app.id), "tiny-delivered"].filter(
    (id) => id !== "chat"
);
const OTHER = "other-app";

const grants = (id: string) => JSON.stringify([`${id}.use`, `${id}.manage`, "drive.read", `${OTHER}.use`]);
const card = (id: string, n: number) => ({ id: `card${id.replace(/[^a-z0-9]/g, "")}${n}`.slice(0, 32).padEnd(8, "0"), app: id, kind: "summary", size: "md", targets: [], hidden: false });

/** What using `id` beside another app leaves on the host. */
function seed(id: string): void {
    for (const key of Object.keys(tables)) delete tables[key];
    settings.clear();
    schemas.clear();
    schemas.add(appSchema(id));
    schemas.add(appSchema(OTHER));
    for (const model of ["role", "orgRole"]) tables[model] = [{ id: `${model}-1`, permissions: grants(id) }];
    for (const model of ["apiKey", "oAuthGrant", "oAuthToken", "oAuthCode", "cliAuthorization"])
        tables[model] = [{ id: `${model}-1`, scopes: grants(id) }];
    const own = card(id, 1);
    const theirs = card(OTHER, 2);
    tables.user = [
        {
            id: "user-1",
            overviewPrefs: JSON.stringify({ widgets: [], appWidgets: [own, theirs], order: [`app:${own.id}`, `app:${theirs.id}`, "clock"], shortcuts: [], greeting: true })
        }
    ];
    settings.set(`${id}.instance`, "{}");
    settings.set(`${id}.google`, "{}");
    settings.set(`${OTHER}.instance`, "{}");
    settings.set("apps.updates.policy", JSON.stringify({ auto: true, apps: { [id]: false, [OTHER]: false } }));
    settings.set("apps.updates.state", JSON.stringify({ [id]: { announced: "1.0.0" }, [OTHER]: { announced: "2.0.0" } }));
    settings.set("apps.updates.waiting", JSON.stringify([id, OTHER]));
}

/** Every place on the host that still names `id`. */
function leftovers(id: string): string[] {
    const found: string[] = [];
    if (schemas.has(appSchema(id))) found.push("schema");
    for (const key of settings.keys()) if (key.startsWith(`${id}.`)) found.push(`setting ${key}`);
    for (const [key, value] of settings) if (key.startsWith("apps.updates.") && value.includes(`"${id}"`)) found.push(`setting ${key}`);
    for (const [model, rows] of Object.entries(tables)) {
        for (const row of rows) if (JSON.stringify(row).includes(`${id}.`) || JSON.stringify(row).includes(`\\"app\\":\\"${id}\\"`)) found.push(`${model} ${row.id}`);
    }
    return found;
}

beforeEach(() => {
    statements.length = 0;
});

describe("uninstalling an app with its data", () => {
    it.each(apps)("leaves nothing of %s, and the other apps' records as they were", async (id) => {
        seed(id);
        expect(leftovers(id).length).toBeGreaterThan(0);
        await purgeAppFootprint(id);
        expect(leftovers(id)).toEqual([]);
        // Another app and the built-in grants are untouched.
        expect(schemas.has(appSchema(OTHER))).toBe(true);
        expect(settings.get(`${OTHER}.instance`)).toBe("{}");
        expect(JSON.parse(settings.get("apps.updates.policy")!).apps).toEqual({ [OTHER]: false });
        expect(JSON.parse(settings.get("apps.updates.waiting")!)).toEqual([OTHER]);
        expect(JSON.parse(tables.role![0]!.permissions!)).toEqual(["drive.read", `${OTHER}.use`]);
        const prefs = JSON.parse(tables.user![0]!.overviewPrefs!);
        expect(prefs.appWidgets.map((one: { app: string }) => one.app)).toEqual([OTHER]);
        expect(prefs.order).toHaveLength(2);
        // Under the migrations' lock, so it never races one.
        expect(statements[0]).toMatch(/pg_advisory_xact_lock/);
    });

    it("is a no-op the second time, so an uninstall that stopped part-way finishes", async () => {
        seed("tiny-delivered");
        await purgeAppFootprint("tiny-delivered");
        const before = JSON.stringify({ tables, settings: [...settings] });
        await purgeAppFootprint("tiny-delivered");
        expect(JSON.stringify({ tables, settings: [...settings] })).toBe(before);
    });

    it("never purges an app that is part of Polaris, or an id that is not an app's", async () => {
        seed("chat");
        await purgeAppFootprint("chat");
        expect(leftovers("chat").length).toBeGreaterThan(0);
        await purgeAppFootprint("../etc");
        expect(statements).toEqual([]);
    });

    it("keeps a grant that only shares a prefix with the app's id", () => {
        expect(withoutAppGrants("crm", JSON.stringify(["crm.use", "crmx.use", "*"]))).toBe(JSON.stringify(["crmx.use", "*"]));
        expect(withoutAppGrants("crm", JSON.stringify(["drive.read"]))).toBeNull();
        expect(withoutAppGrants("crm", "not json")).toBeNull();
    });
});

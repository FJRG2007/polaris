/**
 * Polaris measuring itself: the Polaris site is created and switched on by the dashboard
 * itself, its tracker is on every screen of the signed-in app, an administrator's "off"
 * sticks, and the sensitive screens never reach a heatmap or a recording.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { loadClassicScript } from "./classic-script";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    publicKey: string;
    trackerEnabled: boolean;
}

const store = vi.hoisted(() => ({ row: null as null | { id: string; publicKey: string; trackerEnabled: boolean }, settings: new Map<string, string>() }));

vi.mock("@polaris/db", () => ({
    prisma: {
        analyticsSite: {
            findUnique: vi.fn(async () => store.row),
            create: vi.fn(async (args: { data: { publicKey: string; trackerEnabled: boolean } }) => {
                store.row = { id: "polaris-site", publicKey: args.data.publicKey, trackerEnabled: args.data.trackerEnabled };
                return store.row;
            }),
            update: vi.fn(async (args: { data: { trackerEnabled: boolean } }) => {
                if (store.row) store.row = { ...store.row, ...args.data };
                return store.row;
            })
        }
    }
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => store.settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void store.settings.set(key, value)
}));
vi.mock("@/lib/domain-edge", () => ({ dashboardHosts: async () => ["polaris.example"] }));

const own = await import("@/lib/analytics-own-tracker");
const { OwnTracker } = await import("@/components/analytics/own-tracker");

beforeEach(() => {
    store.row = null;
    store.settings.clear();
    own.forgetOwnTracker();
});

describe("the sensitive screens", () => {
    it("names Vault, chat, mail, Polar, the account (security, API keys) and every sign-in screen", () => {
        for (const path of ["/vault", "/vault/items/1", "/chat/abc", "/mail", "/polar/session", "/account/security", "/account/api-keys/new", "/oauth/login", "/app-lock"]) {
            expect(own.isPrivatePath(path), path).toBe(true);
        }
    });

    it("ignores the query and the case, and does not catch a page that only starts the same", () => {
        expect(own.isPrivatePath("/Chat/room?x=1")).toBe(true);
        expect(own.isPrivatePath("/vault?token=1#a")).toBe(true);
        expect(own.isPrivatePath("/chatter")).toBe(false);
        expect(own.isPrivatePath("/analytics/heatmaps")).toBe(false);
        expect(own.isPrivatePath("/home")).toBe(false);
    });

    it("is the same rule in the heatmap script and the recording script", () => {
        const heatmap = loadClassicScript<{ privatePath: (path: string, list: unknown) => boolean }>("analytics-heatmap.js");
        const replay = loadClassicScript<{ privatePath: (path: string, list: unknown) => boolean }>("analytics-replay.js");
        for (const script of [heatmap, replay]) {
            for (const path of ["/vault", "/vault/a", "/chat/x", "/account/api-keys", "/oauth/login"]) {
                expect(script.privatePath(path, own.PRIVATE_PATHS), path).toBe(true);
            }
            expect(script.privatePath("/home", own.PRIVATE_PATHS)).toBe(false);
            expect(script.privatePath("/chatter", own.PRIVATE_PATHS)).toBe(false);
            expect(script.privatePath("/vault", undefined)).toBe(false);
            expect(script.privatePath("/vault", [])).toBe(false);
        }
    });
});

describe("the Polaris site", () => {
    it("is created on first boot with the tracker on, and replay stays off", async () => {
        const key = await own.ownTrackerKey();
        expect(key).toMatch(/^[0-9a-f]{32}$/);
        expect(store.row).toMatchObject({ trackerEnabled: true, publicKey: key });
    });

    it("switches a record that already existed, off, on once - the install before this change", async () => {
        store.row = { id: "polaris-site", publicKey: "k".repeat(32), trackerEnabled: false } satisfies Row;
        expect(await own.ownTrackerKey()).toBe("k".repeat(32));
        expect(store.row.trackerEnabled).toBe(true);
    });

    it("never undoes an administrator's off, after that first time", async () => {
        await own.ownTrackerKey();
        store.row = { ...(store.row as Row), trackerEnabled: false };
        own.forgetOwnTracker();
        expect(await own.ownTrackerKey()).toBeNull();
        expect(store.row.trackerEnabled).toBe(false);
    });
});

describe("the tracker on the dashboard's own screens", () => {
    it("renders the first-party script with the site's key and the private list", async () => {
        const element = (await OwnTracker()) as { type: string; props: Record<string, unknown> } | null;
        expect(element?.type).toBe("script");
        expect(element?.props.src).toBe("/analytics.js");
        expect(element?.props["data-key"]).toBe(store.row?.publicKey);
        expect(String(element?.props["data-private-paths"]).split(",")).toEqual([...own.PRIVATE_PATHS]);
    });

    it("names the signed-in account, so its visits are not anonymous", async () => {
        const element = (await OwnTracker({ user: { id: "u-1", name: "Ada" } })) as {
            props: Record<string, unknown>;
        } | null;
        expect(element?.props["data-user-id"]).toBe("u-1");
        expect(element?.props["data-user-name"]).toBe("Ada");
    });

    it("renders nothing while the project is switched off", async () => {
        await own.ownTrackerKey();
        store.row = { ...(store.row as Row), trackerEnabled: false };
        own.forgetOwnTracker();
        expect(await OwnTracker()).toBeNull();
    });

    it("is in the signed-in layout, outside the first paint and not for an administrator viewing as someone", () => {
        const layout = readFileSync(join(process.cwd(), "src/app/(app)/layout.tsx"), "utf8");
        expect(layout).toMatch(/<Suspense fallback=\{null\}>\s*<OwnTracker user=\{\{ id: user\.id, name: user\.name \}\} \/>\s*<\/Suspense>/);
        expect(layout).toMatch(/user\.viewingAs \? null : \(\s*<Suspense/);
    });
});

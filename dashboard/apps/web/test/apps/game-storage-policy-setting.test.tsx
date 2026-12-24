/**
 * Where game servers keep their worlds is set in the Game servers app's own
 * settings (Management > Polaris apps > Game servers > Settings), not in
 * Management > Storage.
 *
 * Pinned: Storage no longer draws it; the app's settings page does, for an
 * administrator only; the choice is kept under the key and in the shape it
 * always had, so an instance keeps what it chose before the move; only an
 * administrator saves it, bad input is refused, and the save is recorded. Core
 * never draws it, so with the app not installed it is nowhere.
 */

import { join, resolve } from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_POLICY, parsePolicy } from "@/lib/storage-moves/placement";

const KEY = "storage.gamePolicy";
const NAS = "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";
const OTHER = "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d";

const state = vi.hoisted(() => ({
    user: { id: "admin-1", isAdmin: true },
    stored: new Map<string, string>(),
    audits: [] as Array<Record<string, unknown>>
}));

vi.mock("next/navigation", () => ({
    notFound: (): never => {
        throw new Error("not-found");
    },
    useRouter: () => ({ refresh: () => undefined })
}));
vi.mock("@polaris/app-host", async () => {
    const placement = await import("@/lib/storage-moves/placement");
    return {
        host: {
            session: { requireUser: async () => state.user },
            settingStore: {
                getSetting: async (key: string) => state.stored.get(key) ?? null,
                setSetting: async (key: string, value: string) => void state.stored.set(key, value)
            },
            appStorage: {
                readPolicy: async () => placement.parsePolicy(state.stored.get("storage.gamePolicy") ?? null),
                writePolicy: async (policy: unknown) =>
                    void state.stored.set("storage.gamePolicy", JSON.stringify(policy)),
                nasLocations: async () => [{ id: "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b", name: "Shelf" }],
                gameServersOutOfReach: async () => []
            },
            auditService: {
                recordAudit: async (entry: Record<string, unknown>) => void state.audits.push(entry)
            }
        }
    };
});
vi.mock("@polaris-app/game-servers/src/screens/game-words", () => ({
    gameWords: async () => (key: string) => key
}));

const { saveStoragePolicyAction } =
    await import("@polaris-app/game-servers/src/screens/admin/storage-policy-actions");
const { StoragePolicyCard, defaultValue, samePolicy } =
    await import("@polaris-app/game-servers/src/screens/admin/storage-policy-card");
const { default: GameServersAdminPage } = await import("@polaris-app/game-servers/src/routes/apps/games/admin/page");

type Element = { type?: unknown; props?: Record<string, unknown> };

function find(node: unknown, type: unknown): Element | null {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
        for (const child of node) {
            const hit = find(child, type);
            if (hit) return hit;
        }
        return null;
    }
    const element = node as Element;
    if (element.type === type) return element;
    return find(element.props?.children, type);
}

const KEYS = ["allowedConnectionIds", "defaultConnectionId", "defaultMode", "ownersChoose", "since"];

beforeEach(() => {
    state.user = { id: "admin-1", isAdmin: true };
    state.stored.clear();
    state.audits.length = 0;
});

describe("where game servers keep their worlds, in the app's settings", () => {
    it("is saved under the key and with the keys it always had", async () => {
        const result = await saveStoragePolicyAction({
            defaultMode: "nas",
            defaultConnectionId: NAS,
            ownersChoose: false,
            allowedConnectionIds: [NAS]
        });
        expect(result).toEqual({});
        const stored = JSON.parse(state.stored.get(KEY) ?? "null") as Record<string, unknown>;
        expect(Object.keys(stored).sort()).toEqual(KEYS);
        expect(stored).toMatchObject({
            defaultMode: "nas",
            defaultConnectionId: NAS,
            ownersChoose: false,
            allowedConnectionIds: [NAS]
        });
        expect(typeof stored.since).toBe("string");
        expect(parsePolicy(state.stored.get(KEY) ?? null)).toEqual(stored);
    });

    it("keeps a choice made before the move, and its date while the default stays", async () => {
        const before = {
            defaultMode: "park",
            defaultConnectionId: NAS,
            ownersChoose: true,
            allowedConnectionIds: [NAS, OTHER],
            since: "2026-10-01T00:00:00.000Z"
        };
        state.stored.set(KEY, JSON.stringify(before));
        const page = await GameServersAdminPage();
        expect(find(page, StoragePolicyCard)?.props?.policy).toEqual(before);

        await saveStoragePolicyAction({ ...before, ownersChoose: false });
        expect(JSON.parse(state.stored.get(KEY) ?? "null")).toEqual({ ...before, ownersChoose: false });
    });

    it("reads the default when nothing was ever chosen", async () => {
        const page = await GameServersAdminPage();
        expect(find(page, StoragePolicyCard)?.props).toMatchObject({
            policy: DEFAULT_POLICY,
            nas: [{ id: NAS, name: "Shelf" }],
            outOfReach: []
        });
    });

    it("clears the default's date when worlds stay on the server", async () => {
        const before = { ...DEFAULT_POLICY, defaultMode: "nas", defaultConnectionId: NAS, since: "2026-10-01T00:00:00.000Z" };
        state.stored.set(KEY, JSON.stringify(before));
        await saveStoragePolicyAction({
            defaultMode: "server",
            defaultConnectionId: NAS,
            ownersChoose: true,
            allowedConnectionIds: null
        });
        expect(JSON.parse(state.stored.get(KEY) ?? "null")).toEqual(DEFAULT_POLICY);
    });

    it("is refused to anybody but an administrator, and nothing is stored", async () => {
        state.user = { id: "member-1", isAdmin: false };
        const result = await saveStoragePolicyAction({ ...DEFAULT_POLICY });
        expect(result.error).toBe("adminSettings.errors.notAllowed");
        expect(state.stored.has(KEY)).toBe(false);
        expect(state.audits).toEqual([]);
    });

    it("refuses what is not a policy, and a NAS default with no location", async () => {
        const cloud = await saveStoragePolicyAction({ defaultMode: "cloud", ownersChoose: true });
        expect(cloud.error).toBe("adminSettings.storage.invalid");
        const badId = await saveStoragePolicyAction({ ...DEFAULT_POLICY, defaultConnectionId: "not-an-id" });
        expect(badId.error).toBe("adminSettings.storage.invalid");
        const noNas = await saveStoragePolicyAction({ ...DEFAULT_POLICY, defaultMode: "nas", defaultConnectionId: null });
        expect(noNas.error).toBe("adminSettings.storage.needsNas");
        expect(state.stored.has(KEY)).toBe(false);
    });

    it("records the save", async () => {
        await saveStoragePolicyAction({
            defaultMode: "nas",
            defaultConnectionId: NAS,
            ownersChoose: true,
            allowedConnectionIds: null
        });
        expect(state.audits).toEqual([
            expect.objectContaining({
                actorId: "admin-1",
                action: "storage.policy.update",
                targetType: "setting",
                targetId: KEY,
                metadata: expect.objectContaining({ defaultMode: "nas", defaultConnectionId: NAS })
            })
        ]);
    });

    it("is not found by anybody but an administrator", async () => {
        state.user = { id: "member-1", isAdmin: false };
        await expect(GameServersAdminPage()).rejects.toThrow("not-found");
    });

    it("tells a changed choice from the one saved, whatever the order of locations", () => {
        const saved = {
            ...DEFAULT_POLICY,
            defaultMode: "nas" as const,
            defaultConnectionId: NAS,
            allowedConnectionIds: [NAS, OTHER]
        };
        expect(defaultValue(DEFAULT_POLICY)).toBe("server");
        expect(defaultValue(saved)).toBe(`nas:${NAS}`);
        expect(samePolicy(saved, { ...saved, allowedConnectionIds: [OTHER, NAS] })).toBe(true);
        expect(samePolicy(saved, { ...saved, ownersChoose: false })).toBe(false);
        expect(samePolicy(saved, { ...saved, allowedConnectionIds: null })).toBe(false);
    });
});

describe("Management > Storage", () => {
    const web = resolve(__dirname, "../..");
    const storage = join(web, "src/app/(app)/admin/storage");

    it("no longer draws or saves it", () => {
        for (const file of ["storage-view.tsx", "actions.ts"]) {
            const source = readFileSync(join(storage, file), "utf8");
            expect(source).not.toMatch(/GamePolicyCard|gamePolicy|saveGamePolicyAction/);
        }
    });

    it("never draws it from core, so it is nowhere while the app is not installed", () => {
        const hits: string[] = [];
        const walk = (dir: string) => {
            for (const name of readdirSync(dir)) {
                const path = join(dir, name);
                if (statSync(path).isDirectory()) walk(path);
                else if (/\.tsx?$/.test(name) && /storage-policy-(card|actions)/.test(readFileSync(path, "utf8")))
                    hits.push(path);
            }
        };
        walk(join(web, "src"));
        expect(hits).toEqual([]);
    });
});

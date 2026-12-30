/**
 * The Router's API reads honor the app's PIN lock: a locked session gets no data,
 * and the screen that asked is sent to unlock.
 */

import { openLockScreen } from "@/lib/router/locked-answer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    unlocks: {} as Record<string, number>,
    writes: 0
}));
const unused = vi.hoisted(() => async () => ({}));
const listed = vi.hoisted(() => vi.fn(async () => ({ items: [] })));

vi.mock("@polaris/db", () => ({
    prisma: {
        userSecurity: {
            findUnique: async () => ({ lockedApps: ["router"], pinHash: "hash", pinLength: 4 })
        },
        sessionState: {
            findUnique: async () => ({ appUnlocks: db.unlocks }),
            updateMany: async () => {
                db.writes += 1;
            }
        }
    }
}));
vi.mock("@/lib/session", async () => {
    const { appLockRedirect } = await import("@/lib/app-lock-service");
    return {
        backgroundUser: async () => ({ id: "user-1", isAdmin: true }),
        lockedScreenFor: (path: string) =>
            appLockRedirect("user-1", "session-1", path, Date.now(), false)
    };
});
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));
vi.mock("@/app/(app)/router/equipment/actions", () => ({ listEquipmentAction: listed, controllerViewAction: unused, nativeViewAction: unused, readWanPlanAction: unused, readNetworkPlanAction: unused, readJoinAlertsAction: unused, readStarlinkAction: unused }));
vi.mock("@/app/(app)/router/equipment/ip-actions", () => ({ readInternetAction: unused, readDnsAction: unused }));
vi.mock("@/app/(app)/router/equipment/system-actions", () => ({ readSystemAction: unused, readUsersAction: unused, readUpdateAction: unused, listBackupsAction: unused, readLogAction: unused, readRouterActionsAction: unused }));
vi.mock("@/app/(app)/router/equipment/queue-actions", () => ({ readQueuesAction: unused }));
vi.mock("@/app/(app)/router/equipment/wireguard-actions", () => ({ readWireguardAction: unused }));
vi.mock("@/app/(app)/router/sites/actions", () => ({ readSitesAction: unused }));
vi.mock("@/app/(app)/router/actions", () => ({ listMachinesAction: unused, readRouterAction: unused }));
vi.mock("@/app/(app)/router/access-actions", () => ({ readNetworkAccessAction: unused, listGrantsAction: unused }));
vi.mock("@/app/(app)/router/clients/actions", () => ({ listPoliciesAction: unused }));
vi.mock("@/app/(app)/router/overview-actions", () => ({ readCardAction: unused }));

const { GET } = await import("@/app/api/router/reads/[name]/route");

const ask = () =>
    GET(new Request("http://web:3000/api/router/reads/listEquipmentAction"), {
        params: Promise.resolve({ name: "listEquipmentAction" })
    });

beforeEach(() => {
    db.unlocks = {};
    db.writes = 0;
    listed.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("router reads behind the PIN", () => {
    it("refuses a locked session without running the read", async () => {
        const response = await ask();
        expect(response.status).toBe(423);
        expect((await response.json()).locked).toContain("/app-lock?app=router");
        expect(listed).not.toHaveBeenCalled();
    });

    it("answers an unlocked one without counting it as activity", async () => {
        db.unlocks = { router: Date.now() - 5 * 60 * 1000 };
        const response = await ask();
        expect(response.status).toBe(200);
        expect(listed).toHaveBeenCalledOnce();
        expect(db.writes).toBe(0);
    });

    it("sends the screen that was refused to the unlock screen and back", () => {
        const assign = vi.fn();
        vi.stubGlobal("window", {
            location: { assign, pathname: "/router/wifi", search: "?item=1" }
        });
        openLockScreen(403, { error: "forbidden" });
        expect(assign).not.toHaveBeenCalled();
        openLockScreen(423, { error: "locked", locked: "/app-lock?app=router" });
        expect(assign).toHaveBeenCalledWith(
            "/app-lock?app=router&next=%2Frouter%2Fwifi%3Fitem%3D1"
        );
    });
});

/**
 * A limit on Places: resolved by the real `scopeFor` from a stored row, it caps
 * permissions and lent keys at the listed places and features, on the helpers,
 * actions and routes that read or change a place.
 */

import { serverHost } from "@/lib/app-host/server";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const LISTED = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
// One camera and one device at each place, named after it.
const CAMERA = { listed: "aaaaaaaa-0000-4000-8000-000000000001", other: "aaaaaaaa-0000-4000-8000-000000000002" };
const DEVICE = { listed: "bbbbbbbb-0000-4000-8000-000000000001", other: "bbbbbbbb-0000-4000-8000-000000000002" };
const PLACE_OF: Record<string, string> = {
    [CAMERA.listed]: LISTED,
    [CAMERA.other]: OTHER,
    [DEVICE.listed]: LISTED,
    [DEVICE.other]: OTHER
};

const state = vi.hoisted(() => ({
    entries: null as { id: string; features: string[] }[] | null
}));

vi.mock("@polaris/db", () => {
    const placed = {
        findUnique: async ({ where }: { where: { id: string } }) =>
            where.id in PLACE_OF ? { placeId: PLACE_OF[where.id] } : null,
        findMany: async ({ where }: { where: { placeId?: { in: string[] } } }) =>
            Object.entries(PLACE_OF)
                .filter(([, placeId]) => where.placeId?.in.includes(placeId))
                .map(([id, placeId]) => ({ id, placeId }))
    };
    const only = (kind: string) => ({
        ...placed,
        findMany: async (args: { where: { placeId?: { in: string[] } } }) =>
            (await placed.findMany(args)).filter((row) => row.id.startsWith(kind))
    });
    return {
        Prisma: {},
        prisma: {
            user: { findUnique: async () => ({ isAdmin: false }) },
            userRole: { findMany: async () => [] },
            groupMember: { findMany: async () => [] },
            userGroupMember: { findMany: async () => [] },
            policyAttachment: { findMany: async () => [] },
            resourceScope: {
                findMany: async () =>
                    state.entries ? [{ app: "places", entries: JSON.stringify(state.entries) }] : []
            },
            installedApp: {
                findFirst: async () => ({ id: "install-1", ownerId: "owner", name: "Home" })
            },
            camera: only("a"),
            placeDevice: only("b")
        }
    };
});
vi.mock("@polaris/auth", async () => ({
    scopeFor: (await import("../../../../packages/auth/src/resource-scopes")).scopeFor
}));
// Somebody who lives here: every Places permission, so only the limit refuses.
vi.mock("@/lib/session", () => ({
    sessionCan: async () => true,
    sessionCanAny: async () => true,
    requireUser: async () => ({ id: "u1", name: "Ada", isAdmin: false }),
    requirePermission: async () => ({ id: "u1", name: "Ada", isAdmin: false }),
    homePathForUser: async () => "/"
}));
vi.mock("@/lib/api-session", () => ({
    apiUser: async () => ({ id: "u1", name: "Ada", isAdmin: false })
}));
vi.mock("@polaris-app/places/src/lib/i18n", async () => {
    const { englishPlaces } = await import("@polaris-app/places/messages");
    return { placesT: async () => englishPlaces, placesTFor: async () => englishPlaces };
});
vi.mock("@/lib/access/grants", () => ({
    liveGrants: async () => [],
    grantedSubjects: async () => new Map(),
    grantedActions: async () => new Map(),
    spendGrant: async () => undefined,
    reachesAnySubject: async () => false
}));

// The setup file leaves everybody unlimited; here the real resolution is asked.
serverHost.resourceScopes.scopeFor = async (userId, app) =>
    (await import("@polaris/auth")).scopeFor(userId, app);

const limit = await import("@polaris-app/places/src/lib/limit");
const sharing = await import("@polaris-app/places/src/lib/sharing");

const { seenBy } = await import("@polaris-app/places/src/lib/reach-view");

const USER = { id: "u1", name: "Ada", isAdmin: false } as never;

beforeEach(() => {
    state.entries = [{ id: LISTED, features: ["view"] }];
});

describe("no limit", () => {
    it("keeps what permissions gave", async () => {
        state.entries = null;
        expect(await sharing.mayWatchCamera(USER, CAMERA.other)).toBe(true);
        await expect(sharing.requireDeviceControl(USER, DEVICE.other, "open")).resolves.toBeNull();
        expect(await limit.mayAt("u1", "manage", {})).toBe(true);
    });
});

describe("a limit", () => {
    it("reaches only the listed places, whatever the permissions say", async () => {
        const reach = await sharing.placesReach(USER);
        expect(sharing.reachesCamera(reach, CAMERA.listed)).toBe(true);
        expect(sharing.reachesCamera(reach, CAMERA.other)).toBe(false);
        expect(sharing.reachesDevice(reach, DEVICE.other)).toBe(false);
        expect(seenBy(reach, "devices")).toEqual(new Map([[DEVICE.listed, LISTED]]));
        await expect(sharing.requireDeviceView(USER, DEVICE.other)).rejects.toThrow(
            limit.LIMIT_REFUSAL
        );
    });

    it("asks each act for its own feature", async () => {
        // Viewing a place is neither watching it live nor operating it.
        expect(await sharing.mayWatchCamera(USER, CAMERA.listed)).toBe(false);
        await expect(sharing.requireDeviceControl(USER, DEVICE.listed, "open")).rejects.toThrow(
            limit.LIMIT_REFUSAL
        );
        state.entries = [{ id: LISTED, features: ["live", "control"] }];
        expect(await sharing.mayWatchCamera(USER, CAMERA.listed)).toBe(true);
        expect(await sharing.mayWatchCamera(USER, CAMERA.other)).toBe(false);
        await expect(sharing.requireDeviceControl(USER, DEVICE.listed, "open")).resolves.toBeNull();
        expect(await limit.mayAt("u1", "recordings", { camera: CAMERA.listed })).toBe(false);
    });

    it("brings every feature with manage", async () => {
        state.entries = [{ id: LISTED, features: ["manage"] }];
        for (const feature of ["view", "live", "recordings", "control", "edit"] as const)
            expect(await limit.mayAt("u1", feature, { place: LISTED })).toBe(true);
    });

    it("refuses what stands nowhere, what names nothing and anything house-wide", async () => {
        expect(await limit.mayAt("u1", "view", { camera: "cccccccc" })).toBe(false);
        expect(await limit.mayAt("u1", "view", {})).toBe(false);
        expect(await limit.mayAt("u1", "view", { place: LISTED, camera: CAMERA.other })).toBe(false);
        await expect(limit.requireUnlimited("u1")).rejects.toThrow(limit.LIMIT_REFUSAL);
    });

    it("tells only those who may see the recordings", async () => {
        expect(await limit.thoseWhoMayHear(["u1"], { camera: CAMERA.listed })).toEqual([]);
        state.entries = [{ id: LISTED, features: ["recordings"] }];
        expect(await limit.thoseWhoMayHear(["u1"], { camera: CAMERA.listed })).toEqual(["u1"]);
    });

    it("narrows every camera of a room before its privacy is switched", async () => {
        state.entries = [{ id: LISTED, features: ["control"] }];
        const both = async () => [CAMERA.listed, CAMERA.other];
        await expect(limit.requireCameras("u1", "control", both)).rejects.toThrow(
            limit.LIMIT_REFUSAL
        );
    });
});

/**
 * Every screen action goes through a check, so one added without it fails here.
 * The exceptions narrow their answer instead, by the open place or the reach,
 * or touch nothing of a place.
 */
describe("every Places action", () => {
    const NARROWED = new Set([
        // Filtered by the open place, which the limit chooses from.
        "listCamerasAction",
        "listPlaceHardwareAction",
        "listPlacesAction",
        "devicePageAction",
        "listDeviceOrderAction",
        "saveDeviceOrderAction",
        "liveCamerasAction",
        "listFavoritesAction",
        "setFavoriteAction",
        "deviceHistoryAction",
        "deviceUsageAction",
        "readingHistoryAction",
        "placeOverviewAction",
        "listScenesAction",
        "listAutomationsAction",
        // Through `operateDevice`, which asks the limit for "control".
        "operateDevicesAction",
        "operateDeviceAction",
        "controlLightGroupAction",
        "nowPlayingAction",
        "nowPlayingCommandAction",
        // Built on actions or readers that check.
        "addAutoOffAction",
        "addTemperatureOffAction",
        "searchAutomationDevicesAction",
        "devicesByIdsAction",
        "automationTargetsAction",
        "countAutomationTargetsAction",
        "searchAutomationOptionsAction",
        // Nothing of any place.
        "detectionDefaultsAction",
        "listStorageOptionsAction",
        "machineOptionsAction",
        "accountNetworksAction",
        "stopTalkAction",
        "talkAvailableAction",
        "dismissAccountBannerAction",
        "searchLocationsAction"
    ]);
    const root = join(import.meta.dirname, "../../../places/src/screens");
    const files = [
        "actions.ts",
        "automations/actions.ts",
        "panels/actions.ts",
        "scenes/actions.ts",
        "overview/actions.ts",
        "devices/now-playing-actions.ts",
        "location-actions.ts"
    ];

    it("asks the limit or narrows its answer", () => {
        const unchecked = files.flatMap((file) =>
            readFileSync(join(root, file), "utf8")
                .split(/\nexport async function /)
                .slice(1)
                .filter((body) => !/\b(overLimit|overHouse|requireCameras|requireAt)\(/.test(body.split("\n}\n")[0]!))
                .map((body) => body.slice(0, body.indexOf("(")))
                .filter((name) => !NARROWED.has(name))
        );
        expect(unchecked).toEqual([]);
    });
});

describe("server paths under a limit", () => {
    const refused = "Your access limit does not allow that here. An administrator can change it";

    it("refuses a change, a deletion and a house-wide act", async () => {
        const actions = await import("@polaris-app/places/src/screens/actions");
        state.entries = [{ id: LISTED, features: ["view"] }];
        expect(await actions.saveDeviceAction(DEVICE.listed, { name: "Door" })).toEqual({
            error: refused
        });
        expect(await actions.startCameraAction(CAMERA.other)).toEqual({ error: refused });
        expect(await actions.ptzGoToAction(CAMERA.listed, "1")).toEqual({ error: refused });
        expect(await actions.disconnectDeviceAccountAction("account")).toEqual({ error: refused });
        expect(await actions.listPeopleAction()).toEqual({ error: refused });
    });

    it("serves no camera picture from a place it does not list", async () => {
        const snapshot = await import(
            "@polaris-app/places/src/routes/api/home/cameras/[id]/snapshot/route"
        );
        state.entries = [{ id: LISTED, features: ["live"] }];
        const answer = await snapshot.GET(new Request("http://polaris.test"), {
            params: Promise.resolve({ id: CAMERA.other })
        });
        expect(answer.status).toBe(403);
    });
});

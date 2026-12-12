/**
 * Old links keep working after the split: a Polaris app named in the user
 * marketplace opens on the admin screen, another developer's app named on the
 * admin screen opens in the user marketplace, and the admin screen asks for an
 * admin before it reads anything.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ admin: true }));

vi.mock("next/navigation", () => ({
    notFound: () => {
        throw new Error("not found");
    },
    redirect: (to: string) => {
        throw new Error(`redirect ${to}`);
    }
}));
vi.mock("@/lib/session", () => ({
    requirePermission: vi.fn(async () => ({ id: "reader-1", isAdmin: false })),
    requireAdmin: vi.fn(async () => {
        if (!session.admin) throw new Error("redirect /home?denied=1");
        return { id: "admin-1", isAdmin: true };
    }),
    sessionCan: vi.fn(async () => true)
}));
vi.mock("@/lib/app-extensions/registry", () => ({ adoptAppInstalls: vi.fn(async () => {}) }));
vi.mock("@/lib/mail-server/app-install", () => ({ adoptMailServerApp: vi.fn(async () => {}) }));
vi.mock("@/lib/apps/install-access", () => ({ uninstallAccess: vi.fn(async () => null) }));
const installs = vi.hoisted(() => ({ catalogIds: [] as string[] }));
vi.mock("@/lib/apps/install-service", () => ({
    installForReader: vi.fn(),
    instanceWideInstallIds: vi.fn(async () => []),
    listInstalledApps: vi.fn(async () =>
        installs.catalogIds.map((catalogId) => ({ id: `install-${catalogId}`, catalogId }))
    )
}));
vi.mock("@/app/(app)/vpn/vpn-admin-settings", () => ({ VpnAdminSettings: () => null }));
vi.mock("@/lib/apps/app-services", () => ({
    appHasServices: async () => false,
    listAppServices: async () => []
}));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/app-services-panel", () => ({
    AppServicesPanel: () => null,
    AppServicesSkeleton: () => null
}));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_chat/chat-settings", () => ({
    ChatAdminSettings: () => null
}));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_mail/mail-screen", () => ({
    MailSettingsPage: () => null
}));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_drive/drive-screen", () => ({
    DriveSettingsPage: () => null
}));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_polar/polar-settings", () => ({
    PolarAdminSettings: () => null
}));
vi.mock("@/app/(app)/apps/marketplace/marketplace-view", () => ({ MarketplaceView: () => null }));
vi.mock("@/app/(app)/apps/marketplace/[appId]/app-detail", () => ({
    AppDetail: () => null,
    AppInstallPanel: () => null,
    AppInstallPanelSkeleton: () => null
}));

const { default: MarketplacePage } = await import("@/app/(app)/apps/marketplace/page");
const { default: MarketplaceAppPage } = await import("@/app/(app)/apps/marketplace/[appId]/page");
const { default: PolarisAppsPage } = await import("@/app/(app)/admin/apps/page");
const { default: PolarisAppPage } = await import("@/app/(app)/admin/apps/[appId]/page");
const { default: PolarisAppSettingsPage } =
    await import("@/app/(app)/admin/apps/[appId]/settings/page");
const { loadAppSettingsAction } = await import("@/app/(app)/admin/apps/[appId]/settings/data");

const query = (app?: string) => ({ searchParams: Promise.resolve(app ? { app } : {}) });
const page = (appId: string) => ({
    params: Promise.resolve({ appId }),
    searchParams: Promise.resolve({})
});

beforeEach(() => {
    session.admin = true;
    installs.catalogIds = [];
});

describe("a link to a Polaris app in the user marketplace", () => {
    it("opens the admin screen on it", async () => {
        await expect(MarketplacePage(query("dns-blocker"))).rejects.toThrow(
            "redirect /admin/apps?app=dns-blocker"
        );
    });

    it("opens its page on the admin screen", async () => {
        await expect(MarketplaceAppPage(page("mail-server"))).rejects.toThrow(
            "redirect /admin/apps/mail-server"
        );
    });

    it("leaves the grid alone when it names no app", async () => {
        await expect(MarketplacePage(query())).resolves.toBeTruthy();
    });
});

describe("the admin screen", () => {
    it("is for admins only, the grid and an app's page alike", async () => {
        session.admin = false;
        await expect(PolarisAppsPage(query())).rejects.toThrow("denied");
        await expect(PolarisAppPage(page("calendar"))).rejects.toThrow("denied");
    });

    it("draws a Polaris app's page", async () => {
        await expect(PolarisAppPage(page("calendar"))).resolves.toBeTruthy();
        await expect(PolarisAppsPage(query("calendar"))).resolves.toBeTruthy();
    });

    it("answers an app it does not list with not found", async () => {
        await expect(PolarisAppPage(page("no-such-app"))).rejects.toThrow("not found");
        // A helper another app runs is not listed on its own.
        await expect(PolarisAppPage(page("dns-blocker-engine"))).rejects.toThrow("not found");
    });
});

describe("an app's settings address", () => {
    // The page paints its shell at once; whether the app is installed is decided
    // by the read its region makes after the paint.
    it("paints the shell of an app the catalog knows", async () => {
        await expect(PolarisAppSettingsPage(page("translate"))).resolves.toBeTruthy();
        await expect(PolarisAppSettingsPage(page("no-such-app"))).rejects.toThrow("not found");
    });

    it("draws an installed app's own settings here, never moving to its route", async () => {
        installs.catalogIds = ["translate"];
        await expect(loadAppSettingsAction("translate")).resolves.toEqual({
            screen: "settings",
            services: null
        });
    });

    it("sends back to the app's page while it is not installed", async () => {
        await expect(loadAppSettingsAction("translate")).resolves.toEqual({
            screen: "moved",
            to: "/admin/apps/translate"
        });
        await expect(loadAppSettingsAction("vpn")).resolves.toEqual({
            screen: "moved",
            to: "/admin/apps/vpn"
        });
    });

    it("answers an app with no settings with nothing to draw", async () => {
        await expect(loadAppSettingsAction("dns-blocker")).resolves.toBeNull();
    });
});

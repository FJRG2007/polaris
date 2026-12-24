/**
 * An app runs a build of its own: one it was rolled back to, or one still on
 * its way. A build from before its settings moved to Polaris apps > <app> >
 * Settings has no page to draw there, and the page says so - pointing at the
 * update in the Apps card under it - instead of drawing nothing.
 *
 * Pinned with Game servers, whose player addresses setting moved there from
 * Security.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { renderAppSettings } = vi.hoisted(() => ({
    renderAppSettings: vi.fn(async (): Promise<unknown> => null)
}));

vi.mock("next/navigation", () => ({
    notFound: (): never => {
        throw new Error("not-found");
    },
    redirect: (to: string): never => {
        throw new Error(`redirect:${to}`);
    }
}));
vi.mock("@/lib/session", () => ({ requireAdmin: async () => ({ id: "admin", isAdmin: true }) }));
vi.mock("@/lib/app-bundles/serve-page", () => ({ renderAppSettings }));
vi.mock("@/app/(app)/vpn/vpn-admin-settings", () => ({ VpnAdminSettings: () => null }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_chat/chat-screen", () => ({
    ChatSettingsPage: () => null
}));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_mail/mail-screen", () => ({
    MailSettingsPage: () => null
}));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_drive/drive-screen", () => ({
    DriveSettingsPage: () => null
}));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/_polar/polar-settings", () => ({
    PolarAdminSettings: () => null,
    PolarAgentSettings: () => null,
    PolarChatSettings: () => null
}));
vi.mock("@/app/(app)/admin/apps/[appId]/settings/loader", () => ({
    AppSettingsLoader: function AppSettingsLoader() {
        return null;
    }
}));
vi.mock("@/components/app-bundles/app-updates-card", () => ({ AppUpdatesCard: () => null }));

const { default: SettingsPage } = await import("@/app/(app)/admin/apps/[appId]/settings/page");
const { AppSettingsLoader } = await import("@/app/(app)/admin/apps/[appId]/settings/loader");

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

/** The app's own settings, as the page hands them to the loader, drawn. */
async function ownSettings(appId: string): Promise<unknown> {
    const page = await SettingsPage({
        params: Promise.resolve({ appId }),
        searchParams: Promise.resolve({})
    });
    const loader = find(page, AppSettingsLoader);
    const suspense = loader?.props?.own as Element;
    const own = suspense.props?.children as Element;
    return (own.type as (props: unknown) => Promise<unknown>)(own.props);
}

beforeEach(() => renderAppSettings.mockReset());

describe("an app's settings page with a build that has none to draw", () => {
    it("draws the app's own settings when its build has them", async () => {
        const drawn = { type: "section", props: {} };
        renderAppSettings.mockResolvedValue(drawn);
        expect(await ownSettings("game-servers")).toBe(drawn);
    });

    it("says an update brings them, rather than drawing nothing", async () => {
        renderAppSettings.mockResolvedValue(null);
        const said = (await ownSettings("game-servers")) as Element;
        expect(said.props?.children).toBe("detail.settingsNeedUpdate");
    });
});

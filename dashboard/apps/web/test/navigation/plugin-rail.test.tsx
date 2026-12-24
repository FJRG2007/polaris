// @vitest-environment jsdom

/**
 * Inside a device plugin the rail is the plugin's own: General, one screen per
 * group of settings its manifest declares, the screens every plugin has where
 * they apply, and the way back to the list - never the account's rail. Read from
 * the manifest alone, so any plugin gets one.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { withMessages } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { readPluginManifest, type InstalledPlugin } from "@polaris/core/device-plugins";

let pathname = "/account/plugins/hercules-stream100";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ prefetch: () => {}, push: () => {} }),
    usePathname: () => pathname
}));
vi.mock("@/components/desktop-app", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useDesktopAppSettings: () => true,
    usePhoneAppSettings: () => false
}));
vi.mock("@/app/(app)/app-launcher-actions", () => ({ saveFavoriteAppsAction: async () => ({}) }));
vi.mock("@/app/(app)/launcher-waiting-actions", () => ({
    markLauncherReadAction: async () => ({})
}));
vi.mock("@/components/notifications/notifications-provider", () => ({
    useHoldConversationNotices: () => () => ({ settle: () => undefined, abandon: () => undefined })
}));
vi.mock("@/components/app-unread", () => ({
    useAppUnread: () => ({}),
    useServerUnread: () => ({}),
    anythingWaiting: () => false,
    useNudgeAppUnread: () => () => () => undefined
}));

const nav = await import("@/lib/apps");
const { pluginNavOf } = await import("@/app/(app)/account/plugins/plugin-nav");
const { FavoriteAppsProvider } = await import("@/components/favorite-apps");
const { AppSidebar } = await import("@/components/app-sidebar");
const { RailNavProvider, SeedPluginNav, resetRailNav } = await import("@/components/rail-nav-seed");

const raw = JSON.parse(
    readFileSync(
        join(process.cwd(), "../../../clients/device-plugins/hercules-stream100/manifest.json"),
        "utf8"
    )
) as Record<string, unknown>;
const manifest = readPluginManifest(raw)!;
const installed = { profiles: { active: "default" }, actions: [] } as unknown as Pick<
    InstalledPlugin,
    "profiles" | "actions"
>;
const ALL_OFFERS = { profiles: true, actions: true, official: true };
const BASE = "/account/plugins/hercules-stream100";

beforeEach(() => {
    pathname = BASE;
    window.sessionStorage.clear();
    resetRailNav();
});
afterEach(cleanup);

function rail(children?: React.ReactNode) {
    return withMessages(
        <RailNavProvider seed={{}}>
            <FavoriteAppsProvider initial={[]} initialHome={null}>
                {children}
                <AppSidebar appIds={["overview", "account"]} />
            </FavoriteAppsProvider>
        </RailNavProvider>
    );
}

function hrefs(): string[] {
    return within(screen.getByRole("navigation"))
        .getAllByRole("link")
        .map((link) => link.getAttribute("href") ?? "");
}

describe("a device plugin's rail", () => {
    it("holds one screen per group of the manifest, and the common ones, from the manifest alone", () => {
        const sub = nav.pluginSubapp(
            manifest.id,
            pluginNavOf(manifest, installed, ALL_OFFERS, "es-ES")
        );
        const groups = (manifest.groups ?? []).map((group) => group.key);
        expect(groups).toHaveLength(8);
        expect(
            sub.sections
                .filter((section) => section.group === "Device")
                .map((section) => section.href)
        ).toEqual(groups.map((key) => `${BASE}/settings/${key}`));
        // Named by the plugin, in the reader's language.
        expect(
            sub.sections.find((section) => section.href === `${BASE}/settings/knobs`)?.label
        ).toBe("Ruedas");
        expect(
            sub.sections.filter((section) => !section.group).map((section) => section.href)
        ).toEqual([
            BASE,
            `${BASE}/profiles`,
            `${BASE}/actions`,
            `${BASE}/official`,
            `${BASE}/details`
        ]);
        expect(sub.parent.href).toBe("/account/plugins");
    });

    it("leaves out what a plugin or the app does not have", () => {
        const plain = readPluginManifest({
            ...raw,
            importSource: undefined,
            profiles: undefined,
            groups: [{ key: "only", label: { "en-US": "Only" } }],
            settings: [
                {
                    key: "on",
                    kind: "toggle",
                    label: { "en-US": "On" },
                    default: true,
                    group: "only"
                }
            ]
        })!;
        const sub = nav.pluginSubapp(
            plain.id,
            pluginNavOf(
                plain,
                { actions: [] } as unknown as Pick<InstalledPlugin, "profiles" | "actions">,
                { profiles: false, actions: false, official: false },
                "en-US"
            )
        );
        expect(sub.sections.map((section) => section.href)).toEqual([
            BASE,
            `${BASE}/details`,
            `${BASE}/settings/only`
        ]);
    });

    it("keeps Import & export off the rail: a button on Details, still its own address", () => {
        const sub = nav.pluginSubapp(
            manifest.id,
            pluginNavOf(manifest, installed, ALL_OFFERS, "en-US")
        );
        expect(sub.sections.some((section) => section.href === `${BASE}/transfer`)).toBe(false);
        expect(
            sub.sections.find((section) => section.href === `${BASE}/details`)?.keywords
        ).toEqual(expect.arrayContaining(["import", "export", "backup"]));
        expect(nav.resolveSubapp(`${BASE}/transfer`)?.id).toBe("plugin:hercules-stream100");
    });

    it("is the subject of every address inside a plugin, while the list itself keeps the account's", () => {
        expect(nav.resolveSubapp(`${BASE}/settings/knobs`)?.id).toBe("plugin:hercules-stream100");
        expect(nav.resolveSubapp(`${BASE}/details`)?.id).toBe("plugin:hercules-stream100");
        expect(nav.resolveSubapp("/account/plugins")).toBeNull();
        expect(
            nav.isSectionActive(
                `${BASE}/settings/knobs`,
                BASE,
                nav.pluginSubapp(manifest.id, null).sections
            )
        ).toBe(false);
    });

    it("never draws the account's rail on a plugin's page, before or after the page has read the plugin", () => {
        const account = (nav.APP_SECTIONS.account ?? [])
            .map((section) => section.href)
            .filter((href) => !href.startsWith("/account/plugins"));
        expect(account.length).toBeGreaterThan(3);
        const view = render(rail());
        // Before: the screens every plugin has, and the way back to the list.
        expect(hrefs()).toEqual(
            expect.arrayContaining(["/account/plugins", BASE, `${BASE}/details`])
        );
        expect(hrefs().filter((href) => account.includes(href))).toEqual([]);
        // After: the plugin's own groups too, each its own address.
        view.rerender(
            rail(
                <SeedPluginNav
                    id={manifest.id}
                    nav={pluginNavOf(manifest, installed, ALL_OFFERS, "es-ES")}
                />
            )
        );
        expect(hrefs()).toEqual(
            expect.arrayContaining([
                `${BASE}/settings/knobs`,
                `${BASE}/settings/stream`,
                `${BASE}/profiles`
            ])
        );
        expect(hrefs().filter((href) => account.includes(href))).toEqual([]);
        expect(screen.getByRole("link", { name: "Ruedas" }).getAttribute("href")).toBe(
            `${BASE}/settings/knobs`
        );
    });

    it("marks the group screen that is open, not General", () => {
        pathname = `${BASE}/settings/stream`;
        render(
            rail(
                <SeedPluginNav
                    id={manifest.id}
                    nav={pluginNavOf(manifest, installed, ALL_OFFERS, "es-ES")}
                />
            )
        );
        expect(
            screen
                .getByRole("link", { name: "OBS Studio o Streamlabs" })
                .getAttribute("aria-current")
        ).toBe("page");
        expect(
            screen
                .getAllByRole("link")
                .find((link) => link.getAttribute("href") === BASE)
                ?.getAttribute("aria-current")
        ).not.toBe("page");
    });
});

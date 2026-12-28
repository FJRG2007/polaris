// @vitest-environment jsdom
/**
 * A device plugin has the two pages a Polaris app has. Details opens its store
 * page, laid out as an app's listing: the way back, the header with its
 * status, a row of actions (Open, Settings, what the app offers to do for it,
 * Uninstall), then What's new one version at a time, Permissions and
 * Information. Open goes to the plugin itself: its status, its actions and its
 * settings, with Details one press away. What's new reads the catalog's old
 * one-string changelog as one entry per version, newest first, the latest few open.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readPluginManifest } from "@polaris/core/device-plugins";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useLocale: () => "en-US",
    useTranslations: () => (key: string, values?: Record<string, string | number>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));
const desktop = vi.hoisted(() => ({ bridge: null as unknown }));
vi.mock("@/components/desktop-app", () => ({ useDesktopBridge: () => desktop.bridge }));
vi.mock("@polaris/ui", async (importOriginal) => ({ ...(await importOriginal<object>()), useToast: () => ({ show: vi.fn() }) }));
const confirmed = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock("@/components/confirm-dialog", () => ({
    useConfirm: () => [
        async (options: { title: string }) => {
            confirmed.asked.push(options.title);
            return false;
        },
        null
    ]
}));

const { PluginDetails, PluginPage } = await import("@/app/(app)/account/plugins/plugins-view");
const { resetPluginsCache } = await import("@/lib/device-plugins-client");

const raw = JSON.parse(readFileSync(join(process.cwd(), "../../../clients/device-plugins/hercules-stream100/manifest.json"), "utf8")) as Record<string, unknown>;
const manifest = readPluginManifest(raw)!;
const RELEASE = "https://github.com/FJRG2007/polaris/releases/download/device-addons/";
const CHANGELOG = "0.1.4: four. 0.1.5: five. 0.1.3: three. 0.1.2: two. 0.1.1: one.";

function open({
    installed = true,
    changelog = CHANGELOG,
    runAction,
    page = "details",
    update = null
}: { installed?: boolean; update?: string | null; changelog?: string; runAction?: (id: string, action: string) => Promise<boolean>; page?: "details" | "open" } = {}) {
    const entry = {
        ...raw,
        packages: { "win32-x64": { url: `${RELEASE}a.zip`, sha256: "a".repeat(64), size: 2048 } },
        published: "2026-11-01T00:00:00.000Z",
        changelog
    };
    const copy = {
        id: manifest.id,
        version: "0.1.4",
        enabled: true,
        granted: manifest.permissions,
        manifest: raw,
        update,
        consent: [],
        failed: null,
        run: { state: "sleeping" },
        actions: [{ id: "driver", label: { "en-US": "Set up the driver" }, detail: { "en-US": "The Stream 100 uses another driver." } }]
    };
    const plugins = {
        get: async () => ({
            platform: "win32-x64",
            appVersion: "0.1.200",
            catalog: { schema: 1, issued: "2026-11-01T00:00:00.000Z", plugins: [entry] },
            autoUpdate: true,
            installed: installed ? [copy] : [],
            installing: {}
        }),
        onChange: () => () => undefined,
        settings: async () => ({}),
        setSetting: vi.fn(async () => ({})),
        setEnabled: vi.fn(async () => true),
        setAutoUpdate: vi.fn(async () => true),
        uninstall: vi.fn(async () => true),
        ...(runAction ? { runAction } : {})
    };
    desktop.bridge = { plugins };
    return { plugins, view: render(page === "open" ? <PluginPage id={manifest.id} /> : <PluginDetails id={manifest.id} />) };
}

function sectionTitles(container: HTMLElement): (string | null)[] {
    return [...container.querySelectorAll("h2")].map((heading) => heading.textContent);
}

afterEach(() => {
    cleanup();
    resetPluginsCache();
    confirmed.asked = [];
});

describe("a device plugin's store page (Details)", () => {
    it("has the app listing's sections, in its order, and no settings of its own", async () => {
        const { view } = open({ runAction: async () => true });
        await screen.findByRole("heading", { level: 1, name: manifest.name });
        expect(sectionTitles(view.container)).toEqual(["plugins.detail.changelog", "plugins.detail.permissions", "plugins.detail.information"]);
        expect(screen.getByRole("link", { name: "plugins.page.back" }).getAttribute("href")).toBe("/account/plugins");
    });

    it("puts Open, Settings, the app's own action and Uninstall in the action row", async () => {
        const runAction = vi.fn(async () => true);
        open({ runAction });
        const row = await screen.findByRole("region", { name: "plugins.detail.actions" });
        expect(within(row).getByRole("link", { name: "plugins.card.open" }).getAttribute("href")).toBe(`/account/plugins/${manifest.id}`);
        expect(within(row).getByRole("link", { name: "plugins.detail.settings" }).getAttribute("href")).toBe(`/account/plugins/${manifest.id}#settings`);
        expect(within(row).getByText("The Stream 100 uses another driver.")).toBeTruthy();
        expect(within(row).getByRole("switch", { name: "plugins.detail.enabled" })).toBeTruthy();
        fireEvent.click(within(row).getByRole("button", { name: "Set up the driver" }));
        expect(runAction).toHaveBeenCalledWith(manifest.id, "driver");
        fireEvent.click(within(row).getByRole("button", { name: /plugins\.detail\.uninstall/ }));
        await vi.waitFor(() => expect(confirmed.asked).toEqual([`plugins.detail.uninstallTitle:${manifest.name}`]));
    });

    it("keeps Open beside Update while a newer version waits", async () => {
        open({ update: "0.1.5" });
        const row = await screen.findByRole("region", { name: "plugins.detail.actions" });
        expect(within(row).getByRole("button", { name: "plugins.card.update:0.1.5" })).toBeTruthy();
        expect(within(row).getByRole("link", { name: "plugins.card.open" }).getAttribute("href")).toBe(`/account/plugins/${manifest.id}`);
    });

    it("lists What's new one version at a time, newest first, the rest behind Show all", async () => {
        open();
        const news = await screen.findByRole("region", { name: "plugins.detail.changelog" });
        const versions = () => within(news).getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
        expect(versions()).toEqual(["plugins.detail.release:0.1.5", "plugins.detail.release:0.1.4", "plugins.detail.release:0.1.3"]);
        expect(within(news).getByText("five.")).toBeTruthy();
        // The version this computer runs is marked.
        expect(within(news).getByText("plugins.detail.releaseCurrent")).toBeTruthy();
        fireEvent.click(within(news).getByRole("button", { name: "plugins.detail.releasesAll:5" }));
        expect(versions()).toHaveLength(5);
        expect(within(news).getByText("one.")).toBeTruthy();
        fireEvent.click(within(news).getByRole("button", { name: "plugins.detail.releasesFewer" }));
        expect(versions()).toHaveLength(3);
    });

    it("gives Information the version, size, date, publisher, category, platforms and devices", async () => {
        open();
        const info = await screen.findByRole("region", { name: "plugins.detail.information" });
        const labels = [...info.querySelectorAll("dt")].map((term) => term.textContent);
        const devices = [...new Set(manifest.claims.map((claim) => claim.name))];
        expect(devices.length).toBeGreaterThan(0);
        expect(labels).toEqual([
            "plugins.detail.version",
            "plugins.detail.size",
            "plugins.detail.published",
            "plugins.detail.publisher",
            "plugins.detail.category",
            "plugins.detail.platforms",
            "plugins.detail.devices"
        ]);
        expect(within(info).getByText("0.1.4")).toBeTruthy();
        expect(within(info).getByText(manifest.publisher)).toBeTruthy();
        // The platforms are the ones the catalog has a package for, not every one the plugin builds for.
        expect(within(info).getByText("plugins.platform.windows").querySelector("svg")).toBeTruthy();
        expect(within(info).getByText(devices.join(", "))).toBeTruthy();
    });

    it("offers Install and no Open, settings or uninstall before it is installed, and no What's new without notes", async () => {
        open({ installed: false, changelog: "" });
        const row = await screen.findByRole("region", { name: "plugins.detail.actions" });
        expect(within(row).getByRole("button", { name: "plugins.card.install" })).toBeTruthy();
        expect(within(row).queryByRole("button", { name: /plugins\.detail\.uninstall/ })).toBeNull();
        expect(within(row).queryByRole("link", { name: "plugins.card.open" })).toBeNull();
        expect(screen.queryByRole("region", { name: "plugins.detail.settings" })).toBeNull();
        expect(screen.queryByRole("region", { name: "plugins.detail.changelog" })).toBeNull();
    });
});

describe("a device plugin opened (Open)", () => {
    it("is the plugin itself: its settings, with Details to its store page, and none of the listing's sections", async () => {
        const { view } = open({ page: "open", runAction: async () => true });
        await screen.findByRole("heading", { level: 1, name: manifest.name });
        expect(sectionTitles(view.container)).toEqual(["plugins.detail.settings"]);
        expect(screen.getByRole("region", { name: "plugins.detail.settings" }).id).toBe("settings");
        const row = screen.getByRole("region", { name: "plugins.detail.actions" });
        expect(within(row).getByRole("link", { name: "plugins.card.details" }).getAttribute("href")).toBe(`/account/plugins/${manifest.id}/details`);
        expect(within(row).getByRole("switch", { name: "plugins.detail.enabled" })).toBeTruthy();
        expect(within(row).getByRole("button", { name: "Set up the driver" })).toBeTruthy();
        expect(within(row).queryByRole("link", { name: "plugins.card.open" })).toBeNull();
    });

    it("draws the store page for a plugin that is not installed, since there is nothing to open", async () => {
        const { view } = open({ page: "open", installed: false });
        const row = await screen.findByRole("region", { name: "plugins.detail.actions" });
        expect(within(row).getByRole("button", { name: "plugins.card.install" })).toBeTruthy();
        expect(sectionTitles(view.container)).toEqual(["plugins.detail.changelog", "plugins.detail.permissions", "plugins.detail.information"]);
    });
});

/**
 * The apps the image carries are drawn from their own manifests (BUG-0228): the
 * generated copy matches every package.json, each one's switcher entry, screens
 * and rail switch are where they were when the dashboard listed them by hand,
 * and the published catalog still reads every one of them.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { findApp } from "@/lib/apps/catalog";
import { describe, expect, it } from "vitest";
import { translatorFor } from "@/lib/i18n/translate";
import { localizeApp } from "@/lib/apps/app-words";
import { APP_REPLACES } from "@/lib/apps/replaces";
import { HOST_API } from "@polaris/app-host/version";
import { appScreenshots } from "@/lib/apps/app-screenshots";
import { PERMISSIONS } from "@polaris/core";
import { appEntryFit, readAppCatalog } from "@/lib/apps/runtime-catalog-schema";
import { APP_SECTIONS, POLARIS_APPS } from "@/lib/apps";
import { ADDED_ON, FEATURED, STORE_RANK } from "@/lib/apps/marketplace-store";
import { APP_ICONS, BUNDLED_APPS, placeNavEntries } from "@/lib/apps/bundled-apps";

const dashboard = join(__dirname, "../../../..");
const writer = pathToFileURL(join(dashboard, "scripts/app-catalog.mjs")).href;

type Writer = {
    appManifests: (dashboard: string) => unknown[];
    bundledModule: (packages: unknown[]) => string;
    bundledModulePath: (dashboard: string) => string;
    buildCatalog: (packages: unknown[], index: unknown, hostApi: string, issued: string) => Buffer;
};

describe("the bundled apps' manifests", () => {
    it("are what the image carries: run `node scripts/app-catalog.mjs --bundled` after editing one", async () => {
        const { appManifests, bundledModule, bundledModulePath } = (await import(writer)) as Writer;
        expect(readFileSync(bundledModulePath(dashboard), "utf8")).toBe(
            bundledModule(appManifests(dashboard))
        );
    });

    it("name only icons the dashboard can draw", () => {
        for (const app of BUNDLED_APPS) {
            for (const name of [app.icon, ...(app.sections ?? []).map((section) => section.icon)]) {
                expect(name && APP_ICONS[name], `${app.id}: ${name}`).toBeTruthy();
            }
        }
    });

    it("say everything they draw in English and Spanish", () => {
        for (const app of BUNDLED_APPS) {
            const words = [
                app.name,
                app.summary,
                app.description,
                app.nav?.label,
                app.nav?.description,
                ...(app.sections ?? []).map((section) => section.label)
            ];
            for (const word of words.filter(Boolean))
                expect(word?.["es-ES"], `${app.id}: ${word?.["en-US"]}`).toBeTruthy();
        }
    });

    it("are each read by the published catalog, so publishing one never drops it", async () => {
        const { appManifests, buildCatalog } = (await import(writer)) as Writer;
        const packages = appManifests(dashboard).filter(
            (pkg) => (pkg as { polaris?: { catalog?: unknown } }).polaris?.catalog
        );
        const index = {
            apps: Object.fromEntries(
                packages.map((pkg) => [
                    (pkg as { polaris: { id: string } }).polaris.id,
                    { file: "app.zip", digest: `sha256:${"e".repeat(64)}`, size: 1 }
                ])
            )
        };
        const read = readAppCatalog(
            JSON.parse(
                buildCatalog(packages, index, HOST_API, "2026-12-01T00:00:00.000Z").toString("utf8")
            )
        );
        expect(read?.apps.map((app) => app.id).sort()).toEqual(
            BUNDLED_APPS.map((app) => app.id).sort()
        );
        // Shapes are the reader's own schema's; and an image that carries them runs every one.
        const carried = new Set(read!.apps.map((app) => app.id));
        for (const entry of read!.apps)
            expect(
                appEntryFit(entry, new Set<string>(PERMISSIONS), HOST_API, carried),
                entry.id
            ).toEqual({ ok: true });
    });
});

describe("drawn from them", () => {
    it("keeps the app switcher in the order people know", () => {
        const order = [
            "drive",
            "vault",
            "apps",
            "home",
            "tools",
            "games",
            "vpn",
            "mail-server",
            "router",
            "analytics",
            "telemetry",
            "dns-blocker",
            "arcade",
            "tasks",
            "chat",
            "mail",
            "calendar",
            "crm",
            "hospitality",
            "status-pages",
            "translate",
            "notes"
        ];
        expect(POLARIS_APPS.map((app) => app.id).filter((id) => order.includes(id))).toEqual(order);
    });

    it("gives Hospitality its switcher entry, screens and venue switch", () => {
        expect(POLARIS_APPS.find((app) => app.id === "hospitality")).toMatchObject({
            label: "Hospitality",
            href: "/hospitality",
            category: "work",
            permission: "hospitality.use",
            requiresApp: "hospitality",
            notificationGroups: ["hospitality"]
        });
        expect(
            APP_SECTIONS.hospitality?.map((section) => [
                section.label,
                section.href,
                section.group,
                section.needs ?? null
            ])
        ).toEqual([
            ["Service", "/hospitality", "Floor", null],
            ["Pickup", "/hospitality/calling", "Floor", null],
            ["Delivery", "/hospitality/delivery", "Floor", null],
            ["Bookings", "/hospitality/reservations", "Floor", null],
            ["Customer screen", "/hospitality/display", "Floor", null],
            ["Kitchen", "/hospitality/kitchen", "Kitchen", null],
            ["Pass", "/hospitality/pass", "Kitchen", null],
            ["Register", "/hospitality/till", "Sales", "hospitality.cash.read"],
            ["Reports", "/hospitality/reports", "Sales", "hospitality.reports.read"],
            ["Customers", "/hospitality/customers", "Sales", "hospitality.customers.manage"],
            ["Menu", "/hospitality/menu", "Management", null],
            ["Stock", "/hospitality/stock", "Management", "hospitality.stock.read"],
            ["Clock", "/hospitality/clock", "Management", null],
            ["Devices", "/hospitality/devices", "Administration", "hospitality.settings.read"],
            ["Settings", "/hospitality/settings", "Administration", "hospitality.settings.read"]
        ]);
    });

    it("files Game servers under the switcher id saved rails already use", () => {
        expect(POLARIS_APPS.find((app) => app.id === "games")).toMatchObject({
            href: "/game-servers",
            requiresApp: "game-servers",
            permission: "games.read"
        });
        expect(APP_SECTIONS.games?.[0]).toMatchObject({
            href: "/game-servers",
            hidden: true,
            needs: "games.read",
            requiresApp: "game-servers"
        });
        expect(APP_SECTIONS.home?.find((section) => section.href === "/places/ups")).toMatchObject({
            group: "Devices",
            needs: "system.manage"
        });
    });

    it("lists each app in the catalog with its home, settings and words in the reader's language", () => {
        expect(findApp("calendar")).toMatchObject({
            opensAt: "/calendar",
            settingsAt: "/calendar/admin",
            instanceWide: true
        });
        expect(findApp("game-servers")).toMatchObject({
            settingsAt: "/apps/games/admin",
            capabilities: ["game-manager"],
            consent: { label: "Minecraft EULA" }
        });
        expect(findApp("game-servers")?.instanceWide).toBeUndefined();
        expect(
            localizeApp(translatorFor("es-ES", "catalog"), findApp("hospitality")!)
        ).toMatchObject({
            name: "Hostelería",
            summary: "Lleva un bar o restaurante en tu propia red."
        });
    });

    it("keeps the store's dates, order, featured row, captures and what each replaces", () => {
        expect(ADDED_ON.hospitality).toBe("2026-11-28");
        expect(STORE_RANK.slice(0, 9)).toEqual([
            "home",
            "vpn",
            "calendar",
            "game-servers",
            "crm",
            "mail-server",
            "dns-blocker",
            "status-pages",
            "hospitality"
        ]);
        expect(FEATURED).toEqual(["home", "vpn", "calendar", "game-servers", "crm", "mail-server"]);
        expect(appScreenshots("game-servers", "en-US")).toHaveLength(5);
        expect(APP_REPLACES.calendar?.map((item) => item.logo)).toEqual([
            "google-calendar",
            "proton-calendar",
            "calendly"
        ]);
    });
});

describe("placing a switcher entry", () => {
    const entry = (id: string) => ({
        id,
        label: id,
        description: "",
        icon: APP_ICONS.Package!,
        href: `/${id}`,
        category: "work" as const
    });

    it("follows the entry it names, even one placed in the same pass, and ends the list otherwise", () => {
        const placed = placeNavEntries(
            [entry("a"), entry("b")],
            [
                { entry: entry("d"), after: "c" },
                { entry: entry("c"), after: "a" },
                { entry: entry("e"), after: "missing" }
            ]
        );
        expect(placed.map((item) => item.id)).toEqual(["a", "c", "d", "b", "e"]);
    });
});

/**
 * Core never lists an installable app to draw it (BUG-0228).
 *
 * The catalog, the switcher, the rail and the store read each app's own
 * manifest (`bundled-apps.ts`). This test fails when one of those surfaces
 * names a bundled app's id or its home address again, so an app that is not
 * on a hand-written list can never silently go missing from one.
 *
 * What still names one is listed below with why, and the count is exact: a
 * new mention fails, and so does one that was removed without taking its line
 * off this list, so the list only ever shrinks.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUNDLED_APPS } from "@/lib/apps/bundled-apps";

const dashboard = join(__dirname, "../../../..");

/** Every surface this guard holds, relative to dashboard/. */
const SURFACES = [
    "apps/web/src/lib/apps/catalog.ts",
    "apps/web/src/lib/apps.ts",
    "apps/web/src/lib/apps/bundled-apps.ts",
    "apps/web/src/lib/apps/runtime-apps.ts",
    "apps/web/src/lib/apps/runtime-catalog-schema.ts",
    "apps/web/src/lib/apps/marketplace-store.ts",
    "apps/web/src/lib/apps/app-screenshots.ts",
    "apps/web/src/lib/apps/replaces.ts",
    "apps/web/src/lib/apps/app-words.ts",
    "apps/web/src/app/(app)/apps/marketplace/uninstall-dialog.tsx",
    "apps/web/src/lib/setup/setup-wizard.ts",
    "apps/web/src/lib/setup/sidebar-presets.ts",
    "apps/web/src/components/app-mark.tsx",
    "apps/web/src/components/phone-tabs.tsx",
    "apps/web/src/lib/tours/registry.ts",
    "packages/ui/src/shell/app-logo.tsx",
    "packages/ui/src/shell/product-mark.tsx",
    "../clients/desktop/src/main/launcher.ts"
] as const;

const PRESETS = "follow-up: a `presets` manifest field the setup wizard and the rail presets read";
const LOGOS = "follow-up: `assets.logo` in the manifest, served from the app's bundle, replacing the shared logo set";
const INTERNAL = "out of scope: the game-servers and places internal manifests (`ownedBy`), which move with the app's own catalog of runtimes";
const TOURS = "follow-up: a `tours` manifest field; the tour's steps are core screen anchors today";
const NATIVE = "native: a screen of Servers on every Polaris (`native-apps.ts`), never installed or uninstalled";
const NOT_THE_APP = "not the app: a rail category id, a search keyword, the phone's Home tab or the computer's own games";

/** What a surface may still name, how many times, and why. */
const ALLOWED: Readonly<Record<string, Readonly<Record<string, readonly [number, string]>>>> = {
    "apps/web/src/lib/apps/catalog.ts": { "game-servers": [5, INTERNAL], home: [5, INTERNAL], "/game-servers": [1, INTERNAL] },
    "apps/web/src/lib/apps.ts": {
        calendar: [2, NOT_THE_APP],
        games: [3, NOT_THE_APP],
        home: [2, NOT_THE_APP],
        "/game-servers": [2, "out of scope: where a game server's own screens live (`GAME_SERVERS_BASE`, its breadcrumb), part of the game-servers runtimes"],
        "/servers/security": [1, NATIVE],
        "/servers/cloud": [1, NATIVE]
    },
    // Scene ids, not the apps: Servers is pictured by the captures of its two native screens.
    "apps/web/src/lib/apps/app-screenshots.ts": { "cloud-servers": [1, NATIVE], "security-scans": [1, NATIVE] },
    "apps/web/src/lib/setup/setup-wizard.ts": {
        calendar: [2, PRESETS],
        crm: [2, PRESETS],
        "game-servers": [2, PRESETS],
        games: [2, PRESETS],
        home: [2, PRESETS],
        "status-pages": [2, PRESETS]
    },
    "apps/web/src/lib/setup/sidebar-presets.ts": { calendar: [1, PRESETS], games: [3, PRESETS], home: [3, PRESETS], "status-pages": [1, PRESETS] },
    "apps/web/src/components/app-mark.tsx": Object.fromEntries(
        ["arcade", "calendar", "cloud-servers", "crm", "game-servers", "home", "hospitality", "security-scans", "status-pages", "translate"].map((id) => [id, [1, LOGOS]])
    ),
    "packages/ui/src/shell/app-logo.tsx": Object.fromEntries(
        ["arcade", "calendar", "cloud-servers", "crm", "games", "home", "hospitality", "security-scans", "status-pages", "translate"].map((id) => [id, [1, LOGOS]])
    ),
    "packages/ui/src/shell/product-mark.tsx": Object.fromEntries(["calendar", "crm", "hospitality", "translate"].map((id) => [id, [1, LOGOS]])),
    "apps/web/src/components/phone-tabs.tsx": {
        calendar: [1, "follow-up: a `phoneTab` manifest field for the phone bar's first choices"],
        home: [1, NOT_THE_APP]
    },
    "apps/web/src/lib/tours/registry.ts": {
        games: [2, TOURS],
        "/game-servers": [1, TOURS]
    },
    "../clients/desktop/src/main/launcher.ts": {
        games: [1, NOT_THE_APP],
        "/calendar": [1, "follow-up: the desktop launcher's pages come from the instance's switcher, not a list in the client"]
    }
};

const tokens = [...new Set(BUNDLED_APPS.flatMap((app) => [app.id, app.nav?.id, app.opensAt].filter((token): token is string => Boolean(token))))];

/** The code of a file without its comments, so prose that explains a mechanism is not counted. */
function code(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

function mentions(text: string, token: string): number {
    const escaped = token.replace(/[-/]/g, (char) => `\\${char}`);
    const pattern = token.startsWith("/")
        ? new RegExp(`["'\`]${escaped}(?=["'\`/?])`, "g")
        : new RegExp(`["'\`]${escaped}["'\`]|(^|[\\s{,])${escaped}\\s*:`, "gm");
    return (text.match(pattern) ?? []).length;
}

describe("core surfaces name no bundled app", () => {
    it.each(SURFACES)("%s", (surface) => {
        const text = code(readFileSync(join(dashboard, surface), "utf8"));
        const found = Object.fromEntries(tokens.map((token) => [token, mentions(text, token)]).filter(([, count]) => count));
        const allowed = Object.fromEntries(Object.entries(ALLOWED[surface] ?? {}).map(([token, [count]]) => [token, count]));
        expect(found).toEqual(allowed);
    });

    it("leaves every bundled app's words to its manifest", () => {
        for (const locale of ["en-US", "es-ES"]) {
            const catalog = JSON.parse(readFileSync(join(dashboard, `apps/web/messages/${locale}/catalog.json`), "utf8")) as { apps: Record<string, unknown> };
            expect(BUNDLED_APPS.filter((app) => app.id in catalog.apps).map((app) => app.id)).toEqual([]);
        }
    });

    it("gives every allowance a reason", () => {
        for (const entries of Object.values(ALLOWED)) for (const [, reason] of Object.values(entries)) expect(reason.length).toBeGreaterThan(20);
    });
});

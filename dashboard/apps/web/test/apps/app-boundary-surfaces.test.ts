/**
 * Guard for BUG-0229: the shared surfaces an installed app plugs into - a
 * notice's "Open ..." button, Polar's screen context, pasted-link chips,
 * search's records command, the launcher's clock commands, the notification
 * catalog and the Overview cards - must not name an installable app. A fixed
 * list of apps in core is a scalability bug: an app outside it silently goes
 * missing. Each app says these things in its own manifest instead
 * (`polaris.integrations`, `polaris.catalog`).
 *
 * The app ids and the paths their bundles serve are read from the app
 * packages, so a new app is guarded the day it lands. What still names one is
 * listed below with the reason it stays; the test also fails when an entry no
 * longer matches anything, so the list only ever shrinks.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { staticPrefix } from "@/lib/apps/app-integrations";
import { appPackages, routesOf } from "../helpers/app-integrations";

const DASHBOARD = join(__dirname, "..", "..", "..", "..");

/** The core files of the surfaces this guard covers. */
const SURFACES = [
    "apps/web/src/lib/notifications/notice-target.ts",
    "apps/web/src/lib/polar/screen.ts",
    "apps/web/src/components/rich-text/references.ts",
    "apps/web/src/lib/search/scopes.ts",
    "apps/web/src/lib/search/parse.ts",
    "apps/web/src/components/command-palette.tsx",
    "packages/core/src/schemas/notifications.ts",
    "apps/web/src/lib/overview/catalog.ts",
    "apps/web/src/lib/overview/overview-service.ts",
    "apps/web/src/lib/overview/features.ts",
    "apps/web/src/lib/overview/empty-cards.ts",
    "packages/core/src/schemas/overview.ts"
];

const NOTIFICATIONS =
    "Calendar, Places and Hospitality alert kinds and their groups: stored group mutes (`kind: \"group\"`), the group's mark and access gate, and their translations hang on the group id; moving them to the app manifests is its own change (BUG-0229, not done here).";
const OVERVIEW =
    "Calendar and game-server Overview cards: saved layouts store these card kinds; moving them to `provides.overviewCards` + `overviewWidgets` needs a layout carry-over (BUG-0229, not done here).";

/** What a surface still names, and why. `file` and `token` exactly as reported. */
const ALLOWED: readonly { file: string; token: string; reason: string }[] = [
    { file: "apps/web/src/lib/notifications/notice-target.ts", token: "\"home\"", reason: "The Overview's own `/home`, a core screen; not the Places app, whose id happens to be `home`." },
    { file: "apps/web/src/lib/notifications/notice-target.ts", token: "/places", reason: "`/places/ups/<id>`: UPS alerts are core's own (they outlive Places), so their label is core's." },
    { file: "packages/core/src/schemas/notifications.ts", token: "\"calendar\"", reason: NOTIFICATIONS },
    { file: "packages/core/src/schemas/notifications.ts", token: "\"hospitality\"", reason: NOTIFICATIONS },
    { file: "packages/core/src/schemas/notifications.ts", token: "/calendar", reason: NOTIFICATIONS },
    { file: "packages/core/src/schemas/notifications.ts", token: "/places", reason: NOTIFICATIONS },
    { file: "packages/core/src/schemas/notifications.ts", token: "/hospitality", reason: NOTIFICATIONS },
    {
        file: "packages/core/src/schemas/notifications.ts",
        token: "/apps/servers/security",
        reason: "Security alerts (a vulnerable image, security updates) are core's cross-app `security` group; only the page they open is the security app's, and it moves with the alert kinds."
    },
    { file: "apps/web/src/lib/overview/catalog.ts", token: "\"calendar\"", reason: OVERVIEW },
    { file: "apps/web/src/lib/overview/catalog.ts", token: "/calendar", reason: OVERVIEW },
    { file: "apps/web/src/lib/overview/catalog.ts", token: "/places", reason: "The Places card's link; Places' card is the next one to move with the others." },
    { file: "apps/web/src/lib/overview/overview-service.ts", token: "\"calendar\"", reason: OVERVIEW },
    { file: "apps/web/src/lib/overview/features.ts", token: "\"calendar\"", reason: OVERVIEW },
    { file: "apps/web/src/lib/overview/empty-cards.ts", token: "\"calendar\"", reason: OVERVIEW },
    { file: "packages/core/src/schemas/overview.ts", token: "\"calendar\"", reason: OVERVIEW }
];

function escape(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\/]/g, (char) => (char === "/" ? "\\\\?/" : `\\${char}`));
}

/** Every app id and every path an app's bundle serves, as the tokens that betray one in core. */
function tokens(): { token: string; pattern: RegExp }[] {
    const found = new Map<string, RegExp>();
    for (const app of appPackages()) {
        found.set(`"${app.id}"`, new RegExp(`"${escape(app.id)}["./]`));
        const prefixes = [...new Set(routesOf(app.dir, "page.tsx").map(staticPrefix))].filter((prefix) => prefix.length > 1);
        // The outermost of each: `/calendar` already covers `/calendar/time`.
        for (const prefix of prefixes) {
            if (prefixes.some((other) => other !== prefix && prefix.startsWith(`${other}/`))) continue;
            // A regex source spells `/calendar` as `\/calendar`; either counts.
            found.set(prefix, new RegExp(`(?<![\\w-])${escape(prefix)}(?![\\w-])`));
        }
    }
    return [...found].map(([token, pattern]) => ({ token, pattern }));
}

describe("shared surfaces name no installable app", () => {
    it("finds only what the allowlist explains, and every allowlist entry still matches", () => {
        const all = tokens();
        expect(all.length).toBeGreaterThan(10);
        const hits = new Set<string>();
        for (const file of SURFACES) {
            const text = readFileSync(join(DASHBOARD, file), "utf8");
            for (const { token, pattern } of all) if (pattern.test(text)) hits.add(`${file} ${token}`);
        }
        const allowed = new Set(ALLOWED.map((entry) => `${entry.file} ${entry.token}`));
        expect([...hits].filter((hit) => !allowed.has(hit)).sort()).toEqual([]);
        expect([...allowed].filter((entry) => !hits.has(entry)).sort()).toEqual([]);
    });

    it("gives every allowlist entry a reason", () => {
        for (const entry of ALLOWED) expect(entry.reason.length, `${entry.file} ${entry.token}`).toBeGreaterThan(20);
    });
});

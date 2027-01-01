/**
 * An optional app's permissions, picker area, MCP scopes and MCP tools come from
 * its own manifest when it is registered, never from a list in core or the
 * dashboard (BUG-0227). Two holds:
 *
 * - An app that declares its permissions in its manifest
 *   (`polaris.catalog.permissionDefs`) appears in none of the hand-written
 *   tables: core's permissions, the key picker's labels, hints and areas, the
 *   MCP categories, the finer MCP scopes and their levels.
 * - Core lists no other optional app's permission beyond the ones below, each
 *   waiting to move to its app's manifest. A new one fails here; one moved
 *   comes off this list in the same change.
 */

import { join } from "node:path";
import { readdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

import { PERMISSIONS, PERMISSION_META } from "@polaris/core";
import { SCOPE_GROUPS, SCOPE_HINTS, SCOPE_LABELS } from "@/lib/api-key-scopes";
import { MCP_ONLY_SCOPES, PERMISSION_CATEGORIES } from "@/lib/mcp/scope-table";
import { MCP_LEVEL_AREAS } from "@/lib/mcp/scope-areas";
import { readAppPackage } from "../../../../scripts/app-package.mjs";

/**
 * Optional apps' permissions core still lists, by app. Every one predates
 * manifest permissions and is held by stored roles, keys and grants; each moves
 * to its app's `permissionDefs` (with its MCP scopes and levels) in its own change.
 */
const STILL_IN_CORE: Readonly<Record<string, readonly string[]>> = {
    // The VPN is an official app with no package of its own yet to carry a manifest.
    vpn: ["vpn.use"],
    // The mail server is part of the Mail app's package, which has no manifest catalog yet.
    "mail-server": ["mailserver.manage", "mailserver.send"],
    // Calendar, CRM, Translate, Status pages, Games, Game servers and Places have
    // packages but no `polaris.catalog` yet; their permission prefixes are not
    // their ids (`games.`, `home.`, `status.`), which the move has to rename or alias.
    calendar: ["calendar.use"],
    crm: ["crm.use"],
    translate: ["translate.use"],
    "status-pages": ["status.manage"],
    arcade: ["arcade.open", "arcade.calls"],
    "game-servers": ["games.read", "games.moderate", "games.console", "games.manage"],
    home: ["home.read", "home.control", "home.manage"],
    // Analytics and Tools are official apps built into the dashboard, not packages.
    analytics: ["analytics.write"],
    tools: ["tools.use", "tools.manage"]
};

/** The finer MCP scopes and level areas that stand on those, until their apps move. */
const MCP_STILL_IN_WEB = {
    scopes: [
        "calendar.read",
        "calendar.manage",
        "places.read",
        "places.control",
        "places.routines",
        "places.cameras",
        "gameservers.read",
        "gameservers.moderate",
        "gameservers.manage"
    ],
    levels: ["Calendar", "Home", "Game servers"]
};

const APPS = join(__dirname, "../../..");

/** Every permission key an app package declares in its manifest. */
function manifestPermissions(): { app: string; key: string }[] {
    return readdirSync(APPS).flatMap((name) => {
        try {
            const polaris = readAppPackage(join(APPS, name, "package.json")).polaris ?? {};
            return ((polaris.catalog?.permissionDefs ?? []) as { key: string }[]).map(
                (definition) => ({ app: polaris.id as string, key: definition.key })
            );
        } catch {
            return [];
        }
    });
}

describe("an optional app's permissions are its manifest's", () => {
    it("finds at least one app that declares them, so the hold below is not empty", () => {
        expect(manifestPermissions().map((one) => one.app)).toContain("hospitality");
    });

    it.each(manifestPermissions())("$key ($app) is in no hand-written table", ({ key }) => {
        expect(PERMISSIONS as readonly string[]).not.toContain(key);
        expect(Object.keys(PERMISSION_META)).not.toContain(key);
        expect(Object.keys(SCOPE_LABELS)).not.toContain(key);
        expect(Object.keys(SCOPE_HINTS)).not.toContain(key);
        expect(Object.keys(PERMISSION_CATEGORIES)).not.toContain(key);
        expect(SCOPE_GROUPS.flatMap((group) => group.scopes as readonly string[])).not.toContain(
            key
        );
        expect(Object.values(MCP_ONLY_SCOPES).map((rule) => rule.requires as string)).not.toContain(
            key
        );
    });

    it("lists no other optional app's permission in core than the ones waiting to move", () => {
        const inCore: Record<string, string[]> = {};
        for (const permission of PERMISSIONS) {
            const app = PERMISSION_META[permission].app;
            if (app) (inCore[app] ??= []).push(permission);
        }
        expect(inCore).toEqual(STILL_IN_CORE);
    });

    it("keeps no finer MCP scope or level area of an optional app beyond the ones waiting to move", () => {
        const optional = new Set(Object.values(STILL_IN_CORE).flat());
        const finer = Object.entries(MCP_ONLY_SCOPES)
            .filter(([, rule]) => PERMISSION_META[rule.requires].app || optional.has(rule.requires))
            .map(([scope]) => scope);
        expect(finer.sort()).toEqual([...MCP_STILL_IN_WEB.scopes].sort());
        const appAreas = new Set(
            SCOPE_GROUPS.filter((group) =>
                group.scopes.every((scope) => PERMISSION_META[scope].app)
            ).map((group) => group.title)
        );
        expect(MCP_LEVEL_AREAS.filter((area) => appAreas.has(area)).sort()).toEqual(
            [...MCP_STILL_IN_WEB.levels].sort()
        );
    });
});

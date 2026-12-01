/**
 * Core names no installable app on the surfaces of BUG-0231: update timing,
 * backups, badges, presence, shortcuts, automations and the games played in
 * a call. Each app brings what it integrates with from its manifest and its
 * extension (docs/app-boundaries.md), so an app outside a fixed list cannot go
 * missing.
 *
 * A file still naming an app is listed below with why. The list only shrinks:
 * an entry whose file no longer names one fails too, so it is removed with the
 * move that made it unnecessary.
 */

import { describe, expect, it } from "vitest";
import { join, relative, resolve } from "node:path";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

const DASHBOARD = resolve(__dirname, "../../../..");
const WEB = join(DASHBOARD, "apps/web/src");

/** The surfaces this guard holds, relative to `dashboard/`. */
const SURFACES = [
    "apps/web/src/lib/update-busy.ts",
    "apps/web/src/lib/update-changelog.ts",
    "apps/web/src/lib/backups",
    "apps/web/src/app/api/backups",
    "apps/web/src/app/(app)/apps/backups",
    "apps/web/src/lib/badges",
    "apps/web/src/components/badges",
    "packages/core/src/badges.ts",
    "apps/web/src/lib/presence-activity",
    "packages/core/src/shortcuts.ts",
    "packages/core/src/automation-app-events.ts",
    "packages/core/src/automation-graph.ts",
    "apps/web/src/lib/automations/app-events.ts",
    "apps/web/src/app/(app)/automations",
    "apps/web/src/lib/chat/activity-sessions.ts",
    "apps/web/src/app/(app)/chat/activity-card-actions.ts",
    "apps/web/src/app/(app)/chat/call-activity-actions.ts",
    "apps/web/src/app/(app)/chat/lobby-actions.ts",
    "apps/web/src/app/(app)/chat/room-actions.ts",
    "apps/web/src/app/(app)/chat/game-lobby.tsx",
    "apps/web/src/app/(app)/chat/call-room.tsx",
    "apps/web/src/components/arcade",
    "apps/web/src/lib/arcade",
    "apps/web/src/app/api/arcade"
];

/** Why a file on those surfaces still names an app, until it moves. */
const ALLOWED: Readonly<Record<string, string>> = {
    // Legit exceptions: they stay.
    "apps/web/src/lib/backups/adoption.ts":
        "one-time carry-over of game-world backups stored before the backup engine, behind a per-owner marker",
    "apps/web/src/lib/backups/manage.ts":
        "applyWorldSchedule is the host API (host.backupsManage) the Game servers World screen calls; kept for bundles built against it",

    // Not moved in this PR (docs/bugs/BUG-0231 lists each).
    "packages/core/src/automation-app-events.ts":
        "game-server.* and calendar.* events are stored by name in saved automations; manifest events need `<id>.` names, so moving them needs an alias shim",
    "packages/core/src/automation-graph.ts":
        "the same stored game-server.* event names, for their trigger fields",
    "apps/web/src/lib/automations/app-events.ts":
        "the permission and install check of those stored game-server and calendar events",
    "apps/web/src/app/(app)/automations/shared.tsx":
        "labels, icons and run-error words of home/game-servers/crm nodes, drawn even where the app is not installed; needs a manifest field for node words",
    "apps/web/src/app/(app)/automations/[id]/canvas-editor.tsx":
        "the same node words and the app nodes' own settings panels",
    "apps/web/src/app/(app)/automations/[id]/node-catalog.ts":
        "the catalog groups of the stored game-server events",
    "apps/web/src/app/(app)/automations/automations-list.tsx":
        "the app filter chips of home/crm automations made before the central engine",
    "apps/web/src/app/(app)/automations/runs/[runId]/run-detail.tsx":
        "the run words of home/game-servers/crm nodes",
    "packages/core/src/shortcuts.ts":
        "calendar and places shortcuts: the table is read synchronously in the browser, so an app's shortcuts need a client registry first",
    "packages/core/src/badges.ts":
        "the arcade and servers ladders: stored as ladder:arcade / ladder:servers, worded and drawn on the client; needs a manifest badges field",
    "apps/web/src/lib/badges/badge-service.ts": "counts those two ladders from the arcade and game-server tables",
    "apps/web/src/components/badges/badges-dialog.tsx": "orders those two ladders",
    "apps/web/src/components/badges/badge-icon.tsx": "draws those two ladders",
    "apps/web/src/lib/presence-activity/service.ts":
        "games played together in a call or lobby, read from the activity-session tables that stay in chat until arcade-in-chat moves",
    "apps/web/src/lib/presence-activity/recent.ts": "the same, for recent activity",
    "apps/web/src/lib/chat/activity-sessions.ts":
        "arcade in chat: the activity-session tables and join rules behind a call's games; needs a generic host activity-session API",
    "apps/web/src/app/(app)/chat/activity-card-actions.ts": "arcade in chat (see activity-sessions.ts)",
    "apps/web/src/app/(app)/chat/call-activity-actions.ts": "arcade in chat (see activity-sessions.ts)",
    "apps/web/src/app/(app)/chat/lobby-actions.ts": "arcade in chat (see activity-sessions.ts)",
    "apps/web/src/app/(app)/chat/room-actions.ts": "arcade in chat (see activity-sessions.ts)",
    "apps/web/src/app/(app)/chat/game-lobby.tsx": "arcade in chat (see activity-sessions.ts)",
    "apps/web/src/app/(app)/chat/call-room.tsx": "arcade in chat (see activity-sessions.ts)",
    "apps/web/src/components/arcade/game-invite-dialog.tsx": "arcade in chat (see activity-sessions.ts)",
    "apps/web/src/components/arcade/game-rooms.tsx": "arcade in chat (see activity-sessions.ts)",
    "apps/web/src/lib/arcade/pad-route.ts": "arcade phone pads, served by core routes until arcade-in-chat moves",
    "apps/web/src/lib/arcade/phone-pads.ts": "arcade phone pads (see pad-route.ts)",
    "apps/web/src/lib/arcade/room-code.ts": "arcade room codes for the lobby, with arcade in chat",
    "apps/web/src/app/api/arcade/pad/route.ts": "arcade phone pads (see pad-route.ts)",
    "apps/web/src/app/api/arcade/pad/claim/route.ts": "arcade phone pads (see pad-route.ts)",
    "apps/web/src/app/api/arcade/pad/[id]/route.ts": "arcade phone pads (see pad-route.ts)",
    "apps/web/src/app/api/arcade/pad/[id]/phone/route.ts": "arcade phone pads (see pad-route.ts)"
};

/** Every installable app's id, and its package's folder name, from the manifests. */
function appNames(): string[] {
    const names = new Set<string>();
    for (const folder of readdirSync(join(DASHBOARD, "apps"))) {
        const manifest = join(DASHBOARD, "apps", folder, "package.json");
        if (!existsSync(manifest)) continue;
        const id = (JSON.parse(readFileSync(manifest, "utf8")) as { polaris?: { id?: string } }).polaris?.id;
        if (!id) continue;
        names.add(id);
        names.add(folder);
    }
    return [...names];
}

const NAMES = appNames();
const ALTERNATION = NAMES.map((name) => name.replace(/[-]/g, "\\-")).join("|");
const PATTERNS: readonly RegExp[] = [
    // An app's id as a string, or a key or type under it ("crm.action.notify").
    new RegExp(`["'\`](?:${ALTERNATION})(?:["'\`]|\\.[a-zA-Z])`),
    // An app's tables read by name.
    /\bprisma\.(?:hospitality|arcade|crm|gamePlayer|gameServer|home)[A-Z]\w*/,
    // An app's id as an object key (a ladder, an icon).
    new RegExp(`^\\s*(?:${ALTERNATION})\\s*:`),
    // A core module or route named after an app.
    new RegExp(`["'\`]@/(?:lib|components)/(?:${ALTERNATION})/|/api/(?:${ALTERNATION})/`),
    // An app's constant or a kind of its own.
    /\bGAME_SERVERS_APP_ID\b|minecraft-world/
];

function filesUnder(path: string): string[] {
    if (!existsSync(path)) return [];
    if (statSync(path).isFile()) return /\.(ts|tsx)$/.test(path) ? [path] : [];
    return readdirSync(path).flatMap((entry) => filesUnder(join(path, entry)));
}

/** The surface files that name an app, and the first line of each that does.
 *  A file in a folder named after an app is that app's code living in core. */
function naming(): Map<string, string> {
    const found = new Map<string, string>();
    for (const surface of SURFACES) {
        for (const file of filesUnder(join(DASHBOARD, surface))) {
            const path = relative(DASHBOARD, file).replace(/\\/g, "/");
            const folder = path.split("/").slice(0, -1).find((segment) => NAMES.includes(segment));
            if (folder) {
                found.set(path, `in a folder named ${folder}`);
                continue;
            }
            const lines = readFileSync(file, "utf8").split("\n");
            const line = lines.find((text) => !/^\s*(\/\/|\*|\/\*)/.test(text) && PATTERNS.some((pattern) => pattern.test(text)));
            if (line) found.set(path, line.trim());
        }
    }
    return found;
}

describe("core names no installable app on these surfaces", () => {
    const found = naming();

    it("reads the apps from their manifests", () => {
        expect(NAMES).toEqual(expect.arrayContaining(["hospitality", "game-servers", "arcade", "crm"]));
        expect(existsSync(WEB)).toBe(true);
    });

    it("names one only where the list says why", () => {
        const unlisted = [...found].filter(([file]) => !ALLOWED[file]).map(([file, line]) => `${file}: ${line}`);
        expect(unlisted).toEqual([]);
    });

    it("keeps no entry for a file that no longer names one", () => {
        expect(Object.keys(ALLOWED).filter((file) => !found.has(file))).toEqual([]);
    });

    it("gives every entry a reason", () => {
        for (const reason of Object.values(ALLOWED)) expect(reason.length).toBeGreaterThan(20);
    });
});

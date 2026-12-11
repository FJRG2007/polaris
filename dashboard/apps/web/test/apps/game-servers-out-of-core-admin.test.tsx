/**
 * Game servers are an optional app, so core admin says nothing about them when
 * the app is not installed. What core admin used to show for them lives in the
 * app's own settings (Management > Polaris apps > Game servers > Settings) or is
 * drawn only while the app is installed.
 *
 * Pinned: the game ports card left Management > Domains > Ports for the app's
 * settings, and links to its old place land there; the app reaches the card
 * through the host's UI, not by importing the dashboard; Polaris Cloud draws its
 * games section only with the app installed; the Minecraft sign-in card in
 * Integrations is offered only with the app installed.
 */

import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    GAME_SERVERS_SETTINGS,
    MOVED_ANCHORS,
    movedAnchorHref
} from "@/app/(app)/admin/domains/moved-anchors";

const WEB = resolve(__dirname, "../..");
const APP = resolve(WEB, "../game-servers");

function source(path: string): string {
    return readFileSync(path, "utf8");
}

describe("game servers stay out of core admin", () => {
    it("draws no game ports card on Management > Domains > Ports", () => {
        const view = source(resolve(WEB, "src/app/(app)/admin/domains/ports-view.tsx"));
        expect(view).not.toMatch(/GamePortsCard|game-ports-card/);
    });

    it("draws the game ports card in the app's settings, through the host", () => {
        const page = source(resolve(APP, "src/routes/apps/games/admin/page.tsx"));
        expect(page).toMatch(/<GamePortsSection \/>/);
        const section = source(resolve(APP, "src/screens/admin/game-ports-section.tsx"));
        expect(section).toMatch(/hostUi\.adminGamePorts\.GamePortsCard/);
        expect(section).not.toMatch(/@\/|apps\/web/);
        const client = source(resolve(WEB, "src/components/app-host/client.tsx"));
        expect(client).toMatch(/adminGamePorts: \{ GamePortsCard \}/);
    });

    it("sends links to the old game ports anchor to the app's settings", () => {
        expect(GAME_SERVERS_SETTINGS).toBe("/admin/apps/game-servers/settings");
        expect(MOVED_ANCHORS["game-ports"]).toBe(GAME_SERVERS_SETTINGS);
        expect(movedAnchorHref("#game-ports")).toContain(GAME_SERVERS_SETTINGS);
    });

    it("points the game panels at the app's settings, not at Domains", () => {
        for (const panel of ["ark-panel.tsx", "minecraft-panel.tsx"]) {
            const text = source(resolve(APP, "src/screens/installed", panel));
            expect(text).not.toMatch(/admin\/domains\/ports/);
        }
    });

    it("draws Polaris Cloud's games section only with the app installed", () => {
        const card = source(resolve(WEB, "src/app/(app)/admin/domains/cloud-card.tsx"));
        expect(card).toMatch(/view\.gamesApp \?/);
        const service = source(resolve(WEB, "src/lib/polaris-cloud/service.ts"));
        expect(service).toMatch(/gamesAppInstalled\(\)/);
    });

    it("offers the Minecraft sign-in in Integrations only with the app installed", () => {
        const data = source(resolve(WEB, "src/app/(app)/admin/integrations/data.ts"));
        expect(data).toMatch(/isAppInstalled\(GAME_SERVERS_APP_ID\)/);
        expect(data).toMatch(/entry\.slug !== "minecraft" \|\| gamesApp/);
        expect(data).toMatch(/const cards: IntegrationCard\[\] = offered\.map/);
    });
});

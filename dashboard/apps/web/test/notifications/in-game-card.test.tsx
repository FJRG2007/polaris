/**
 * The Messages in Minecraft card, drawn from what the Game servers manifest
 * declares, before and after a server knows which player an account is.
 *
 * Until then there is nothing a choice would change, so the choices are shown
 * but cannot be made, and the card says what makes them possible and links to
 * where it is done.
 */

import { withMessages } from "../setup/i18n";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { manifestEntry } from "../helpers/app-manifests";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
    usePathname: () => "/account/notifications"
}));

vi.mock("@/app/(app)/app-launcher-actions", () => ({
    setAppMuteMentionsAction: vi.fn(async () => ({}))
}));
vi.mock("@/app/(app)/account/notifications/actions", () => ({
    saveNotificationRuleAction: vi.fn(),
    saveSoundVolumeAction: vi.fn(),
    setAppNotificationSettingAction: vi.fn()
}));

const { NotificationSettingsView } =
    await import("@/app/(app)/account/notifications/notification-settings-view");
const { wordNotificationSetting } = await import("@/lib/apps/app-notification-settings");
const { runtimeAppEntrySchema } = await import("@/lib/apps/runtime-catalog-schema");

/** The card the page builds for Game servers, from its own manifest. */
function gameServersCard(ready: boolean, value = "auto") {
    const [declared] = runtimeAppEntrySchema.parse(
        manifestEntry("game-servers")
    ).notificationSettings;
    return {
        appId: "game-servers",
        appName: "Game servers",
        settings: [{ ...wordNotificationSetting(declared!, "en-US"), value, ready }]
    };
}

function page(cards: ReturnType<typeof gameServersCard>[]): string {
    return renderToStaticMarkup(
        withMessages(
            <NotificationSettingsView
                rules={[]}
                destinations={[]}
                senders={[]}
                deliveries={[]}
                appSettings={cards}
            />
        )
    );
}

function card(ready: boolean): string {
    const markup = page([gameServersCard(ready)]);
    const start = markup.indexOf("Messages in Minecraft");
    expect(start).toBeGreaterThan(-1);
    return markup.slice(start, start + 4000);
}

describe("the Messages in Minecraft card", () => {
    it("cannot be chosen until a server knows which player the account is, and says how", () => {
        const markup = card(false);
        expect(markup.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(3);
        expect(markup).toContain("No server knows which player is you yet");
        expect(markup).toContain('href="/account/connections?return=%2Faccount%2Fnotifications"');
    });

    it("sits in the card of the app that declares it, absent with no such app", () => {
        const shown = page([gameServersCard(true)]);
        expect(shown.indexOf("Game servers")).toBeGreaterThan(-1);
        expect(shown.indexOf("Game servers")).toBeLessThan(shown.indexOf("Messages in Minecraft"));
        // No longer under the generic bucket of every app's alerts.
        expect(shown).not.toContain("From your apps");
        expect(page([])).not.toContain("Game servers");
        expect(page([])).not.toContain("Messages in Minecraft");
    });

    it("offers the three choices once it does, and says what the chosen one means", () => {
        const markup = card(true);
        expect(markup).not.toContain("No server knows which player is you yet");
        expect(markup).not.toContain('href="/account/connections');
        expect(markup).toContain("Direct messages and groups of up to 10 people.");
        for (const label of ["Direct", "Everything", "Off"]) expect(markup).toContain(`>${label}<`);
    });
});

/**
 * The Chat message rows an app's delivery channel adds: a toggle per kind of
 * message once it can be switched, and the reason with where to fix it until then.
 */

import { withMessages } from "../setup/i18n";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
    usePathname: () => "/account/notifications"
}));

const { EventGroup, EventGroups } = await import("@/app/(app)/account/notifications/event-groups");

function chat(ready: boolean): string {
    return renderToStaticMarkup(
        withMessages(
            <EventGroup
                group="chat"
                open
                onToggle={vi.fn()}
                state={new Map()}
                destinations={[]}
                onChange={vi.fn()}
                hold={{
                    holds: { mutes: {}, schedules: {} },
                    timeZone: "UTC",
                    onMute: vi.fn(),
                    onSchedule: vi.fn()
                }}
                channels={[
                    {
                        appId: "game-servers",
                        id: "messagesInGame",
                        label: "Minecraft",
                        description: "In the game chat.",
                        rows: ["chat.direct", "chat.rooms"],
                        on: ["chat.direct"],
                        ready,
                        unavailable: {
                            message: "No server knows which player is you yet.",
                            action: { label: "Connected accounts", path: "/account/connections" }
                        }
                    }
                ]}
                onToggleChannel={vi.fn()}
            />
        )
    );
}

describe("an app's channel on the Chat message rows", () => {
    it("is one toggle on each row, pressed where it is on", () => {
        const markup = chat(true);
        expect(markup).toContain("Direct messages");
        expect(markup).toContain("Channels and large groups");
        expect(markup.match(/aria-pressed="true"/g)).toHaveLength(1);
        expect(markup.match(/aria-pressed="false"/g)).toHaveLength(1);
        expect(markup).not.toContain("No server knows which player is you yet");
    });

    it("says why instead of a dead toggle, and where to fix it", () => {
        const markup = chat(false);
        expect(markup).not.toContain("aria-pressed");
        expect(markup).toContain("No server knows which player is you yet");
        expect(markup).toContain('href="/account/connections?return=%2Faccount%2Fnotifications"');
    });
});

describe("an account with no Chat alerts", () => {
    it("is still offered the channel it can turn off", () => {
        const markup = renderToStaticMarkup(
            withMessages(
                <EventGroups
                    state={new Map()}
                    destinations={[]}
                    onChange={vi.fn()}
                    hold={{
                        holds: { mutes: {}, schedules: {} },
                        timeZone: "UTC",
                        onMute: vi.fn(),
                        onSchedule: vi.fn()
                    }}
                    channels={[
                        {
                            appId: "game-servers",
                            id: "messagesInGame",
                            label: "Minecraft",
                            description: "In the game chat.",
                            rows: ["chat.direct"],
                            on: ["chat.direct"],
                            ready: true
                        }
                    ]}
                    onToggleChannel={vi.fn()}
                />
            )
        );
        expect(markup).toContain('aria-pressed="true"');
    });
});

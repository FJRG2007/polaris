// @vitest-environment jsdom
/** Leaving the screen a game was put on a TV from takes it off the TV. */

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string) => key
}));

const { CastPanel } = await import("@/components/cast/cast-panel");

const session = {
    id: "show-1",
    deviceId: "polaris:tv",
    deviceName: "TV",
    title: "A game",
    live: true,
    state: { phase: "playing", position: null, duration: null, volume: null, muted: false, error: null },
    allowed: ["stop" as const]
};

const fetched = vi.fn(async () => Response.json({ sessions: [session] }));
const stops = () =>
    (fetched.mock.calls as unknown as [string, RequestInit?][]).filter(
        ([url, init]) =>
            url === "/api/cast/sessions/show-1" && String(init?.body).includes('"stop"')
    );

const panel = (endOnLeave: boolean) =>
    render(
        <CastPanel
            source={null}
            title="A game"
            initial={session as never}
            endOnLeave={endOnLeave}
        />
    );

beforeEach(() => {
    fetched.mockClear();
    vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("endOnLeave", () => {
    it("stops the show when the panel closes", () => {
        panel(true).unmount();
        expect(stops()).toHaveLength(1);
        expect(stops()[0]![1]).toMatchObject({ keepalive: true });
    });

    it("stops the show when the page closes", () => {
        panel(true);
        window.dispatchEvent(new Event("pagehide"));
        expect(stops()).toHaveLength(1);
    });

    it("leaves a cast alone where it was not asked for", () => {
        panel(false).unmount();
        expect(stops()).toHaveLength(0);
    });
});

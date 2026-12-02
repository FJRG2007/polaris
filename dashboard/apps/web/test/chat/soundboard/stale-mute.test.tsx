// @vitest-environment jsdom

/**
 * The soundboard button after unmuting (BUG-0262).
 *
 * The board is asked as the call opens, usually while the microphone is still
 * off, so its answer says "muted". That answer must not keep the button disabled
 * once the reader unmutes: the microphone is this browser's to know.
 */

import { MessagesWrapper } from "../../setup/i18n";
import type { CallState } from "@/app/(app)/chat/call-state";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/app/(app)/chat/soundboard-actions", () => ({
    favoriteSoundAction: async () => ({}),
    playSoundAction: async () => ({}),
    stopSoundAction: async () => ({})
}));

const { SoundboardButton } = await import("@/app/(app)/chat/soundboard-picker");

const MEETING = "33333333-3333-4333-8333-333333333333";

function board(refusal: string | null) {
    return { refusal, external: true, groups: [], favorites: [], manageSpaceId: null, cooldownMs: 1000 };
}

function callWith(micOn: boolean): CallState {
    return {
        micOn,
        deafened: false,
        moderation: { serverMuted: false, serverDeafened: false }
    } as unknown as CallState;
}

function draw(micOn: boolean) {
    return (
        <MessagesWrapper>
            <SoundboardButton meetingId={MEETING} call={callWith(micOn)} />
        </MessagesWrapper>
    );
}

const trigger = () => screen.getByRole("button") as HTMLButtonElement;

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("the soundboard button after unmuting", () => {
    it("is enabled once the microphone is on, whatever the call's first answer said", async () => {
        const fetcher = vi.fn(async () => Response.json({ board: board("muted") }));
        vi.stubGlobal("fetch", fetcher);
        const view = render(draw(false));
        await waitFor(() => expect(fetcher).toHaveBeenCalled());
        expect(trigger().disabled).toBe(true);

        view.rerender(draw(true));
        expect(trigger().disabled).toBe(false);
    });

    it("still honors what only the server knows", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => Response.json({ board: board("denied") })));
        render(draw(true));
        await waitFor(() => expect(trigger().disabled).toBe(true));
    });
});

// @vitest-environment jsdom

/**
 * The online library is one more section of the soundboard, like a space's,
 * not a separate source to switch to: popular sounds before anything is typed,
 * the search once something is, and nowhere a name of where they come from. A
 * space with no picture shows its initials in the column.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@/app/(app)/chat/soundboard-actions", () => ({
    favoriteSoundAction: async () => ({}),
    playSoundAction: async () => ({}),
    stopSoundAction: async () => ({})
}));

const { SoundboardPanel } = await import("@/app/(app)/chat/soundboard-picker");

const MEETING = "55555555-5555-4555-8555-555555555555";

const board = {
    refusal: null,
    external: true,
    groups: [
        {
            spaceId: "66666666-6666-4666-8666-666666666666",
            spaceName: "Crew Team",
            spaceColor: "#7c5cff",
            here: true,
            sounds: [
                {
                    id: "space:66666666-6666-4666-8666-666666666666:a1",
                    spaceId: "66666666-6666-4666-8666-666666666666",
                    name: "Airhorn",
                    emoji: "📯",
                    volume: 1,
                    durationMs: 1000,
                    uploaderName: null,
                    createdAt: "2026-01-01T00:00:00.000Z"
                }
            ]
        }
    ],
    favorites: [],
    manageSpaceId: null,
    cooldownMs: 1000
};

const instant = (slug: string, name: string) => ({
    slug,
    name,
    sourceUrl: `https://www.myinstants.com/en/instant/${slug}/`
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("the soundboard's online library", () => {
    it("is a section beside the spaces, popular first, searched from the same box", async () => {
        const asked: string[] = [];
        vi.stubGlobal(
            "fetch",
            vi.fn(async (input: string) => {
                const url = new URL(input, "http://polaris.test");
                if (url.pathname === "/api/chat/myinstants/status") return Response.json({ value: { online: true } });
                if (url.pathname === "/api/chat/myinstants") {
                    const q = url.searchParams.get("q") ?? "";
                    asked.push(q);
                    const results = q ? [instant("faaah-63455", "FAAAH")] : [instant("vine-boom-sound-70972", "VINE BOOM SOUND")];
                    return Response.json({ value: { page: { results, hasMore: false } } });
                }
                return new Response(null, { status: 404 });
            })
        );
        render(
            <MessagesWrapper>
                <SoundboardPanel meetingId={MEETING} board={board as never} onFavorites={() => undefined} />
            </MessagesWrapper>
        );

        await screen.findByRole("button", { name: "Play VINE BOOM SOUND" });
        expect(asked).toEqual([""]);
        // No source switch, and no source named anywhere in the picker.
        expect(screen.queryByText(/myinstants/i)).toBeNull();
        expect(screen.queryByRole("radiogroup")).toBeNull();

        const column = screen.getByRole("navigation", { name: "Sound sections" });
        expect(within(column).getByRole("button", { name: "More sounds" })).toBeTruthy();
        // A space with no picture: its initials, as in the server rail.
        expect(within(column).getByRole("button", { name: "Crew Team" }).textContent).toContain("CT");

        fireEvent.change(screen.getByRole("textbox", { name: "Search sounds" }), { target: { value: "faaah" } });
        await screen.findByRole("button", { name: "Play FAAAH" }, { timeout: 2000 });
        expect(asked).toContain("faaah");
        await waitFor(() => expect(screen.queryByRole("button", { name: "Play VINE BOOM SOUND" })).toBeNull());
    });
});

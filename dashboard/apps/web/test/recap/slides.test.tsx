// @vitest-environment jsdom
import * as core from "@polaris/core";
import type { Recap } from "@/lib/recap/service";
import { translatorFor } from "@/lib/i18n/translate";
import { buildSlides } from "@/app/(app)/year/slides";
import { StoryPlayer } from "@/app/(app)/year/story-player";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

Element.prototype.setPointerCapture = vi.fn();
afterEach(cleanup);

const recap: Recap = {
    year: 2026,
    stats: {
        ...core.EMPTY_RECAP_STATS,
        messages: 1234,
        messagesByMonth: [1234, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        activeDays: 40,
        topChannels: [
            { name: "general", count: 9, kind: "text" },
            { name: "Family", count: 8, kind: "group" }
        ],
        topPeople: [{ id: "a", name: "Ana", count: 7 }]
    },
    music: {
        source: "spotify",
        tracks: [
            {
                name: "A song",
                artists: "One, Two, Three, Four, Five",
                imageUrl: null,
                previewUrl: null
            }
        ],
        artists: ["One"]
    },
    reconnectSpotify: false,
    archetype: "connector",
    worn: false
};

function slidesOf(over: Partial<Parameters<typeof buildSlides>[0]> = {}) {
    return buildSlides({
        t: translatorFor("en-US", "year"),
        locale: "en-US",
        recap,
        instance: null,
        year: 2026,
        worn: false,
        onOptOut: vi.fn(),
        onWear: vi.fn(),
        onShare: vi.fn(),
        onReplay: vi.fn(),
        ...over
    });
}

const show = (id: string) => render(<>{slidesOf().find((slide) => slide.id === id)!.node}</>);

describe("the slides of a year", () => {
    it("are only the ones with something on them", () => {
        expect(slidesOf().map((slide) => slide.id)).toEqual([
            "intro",
            "tracks",
            "artists",
            "messages",
            "people",
            "channels",
            "type",
            "end"
        ]);
        expect(slidesOf({ recap: null }).map((slide) => slide.id)).toEqual(["intro"]);
    });

    it("cut a long list of artists off under the song instead of beside it", () => {
        show("tracks");
        const artists = screen.getByText("One, Two, Three, Four, Five");
        expect(artists.className).toContain("truncate");
        expect(artists.className).not.toContain("shrink-0");
        expect(artists.parentElement!.contains(screen.getByText("A song"))).toBe(true);
    });

    it("start the top song's preview with the story", () => {
        vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
        const play = vi
            .spyOn(HTMLMediaElement.prototype, "play")
            .mockRejectedValue(new Error("refused"));
        const track = { ...recap.music!.tracks[0]!, previewUrl: "https://example.test/a.mp3" };
        const slides = slidesOf({
            recap: { ...recap, music: { ...recap.music!, tracks: [track] } }
        });
        const { container } = render(<>{slides.find((slide) => slide.id === "tracks")!.node}</>);
        expect(container.querySelector("audio")!.getAttribute("src")).toBe(track.previewUrl);
        expect(play).toHaveBeenCalledTimes(1);
        vi.restoreAllMocks();
    });

    it("put a face beside everybody, initials under the photo", () => {
        const { container } = show("people");
        const face = container.querySelector("[data-avatar]")!;
        expect(face.querySelector("img")!.getAttribute("src")).toBe("/api/avatar/a");
        expect(face.textContent).toBe("AN");
    });

    it("ask for artwork through Polaris, and draw initials where there is none", () => {
        const art = "https://i.scdn.co/image/abc";
        const slides = slidesOf({
            recap: { ...recap, music: { ...recap.music!, artistImages: [art] } }
        });
        const { container } = render(<>{slides.find((slide) => slide.id === "artists")!.node}</>);
        expect(container.querySelector("img")!.getAttribute("src")).toBe(
            `/api/media/remote-image?url=${encodeURIComponent(art)}`
        );
        cleanup();
        expect(show("artists").container.querySelector("img")).toBeNull();
    });

    it("mark a channel with #, and leave a group its own name", () => {
        show("channels");
        expect(screen.getByText("#general")).toBeTruthy();
        expect(screen.getByText("Family")).toBeTruthy();
    });

    it("stop the story while the months are open", () => {
        const labels = {
            story: "Story",
            close: "Close",
            next: "Next",
            previous: "Previous",
            pause: "Pause",
            play: "Play",
            mute: "Mute",
            unmute: "Sound on",
            soundBlocked: "Tap for sound",
            progress: (current: number, total: number) => `${current}/${total}`
        };
        const slides = slidesOf().filter(
            (slide) => slide.id === "messages" || slide.id === "people"
        );
        render(<StoryPlayer slides={slides} onClose={() => {}} labels={labels} />);
        expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "See month by month" }));
        expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
        const chart = screen.getByRole("list");
        fireEvent.pointerDown(chart, { clientX: 10 });
        fireEvent.pointerUp(chart, { clientX: 10 });
        expect(screen.getByText("messages sent")).toBeTruthy();
    });
});

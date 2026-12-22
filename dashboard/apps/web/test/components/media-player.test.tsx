// @vitest-environment jsdom

/**
 * What the player is built with, which is the half nobody sees until it is
 * wrong.
 *
 * Two of these settings are the difference between a player and a rectangle
 * with a picture in it. A video opened over the conversation has to take the
 * space bar - it IS the screen at that moment - while a player sitting in a list
 * of messages must not, because space is how a page scrolls and forty of them
 * would fight over it. And a player with somewhere to save from has to say so:
 * Polaris replaced the browser's own menu, so a player with no download control
 * is a file with no way out.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

/** What the player was constructed with, for the last one built. */
let built: { options: Record<string, unknown> } | null = null;

vi.mock("plyr", () => ({
    default: class {
        constructor(element: HTMLElement, options: Record<string, unknown>) {
            built = { options };
            // What the real one does to the page: the element is moved into a
            // frame of Plyr's own, out of the parent React put it in.
            const parent = element.parentNode;
            if (parent) {
                const frame = document.createElement("div");
                frame.className = "plyr";
                parent.insertBefore(frame, element);
                frame.appendChild(element);
            }
        }
        destroy() {}
    }
}));

// The cast button talks to the server; what is pinned here is which players
// carry it and with what source.
vi.mock("@/components/cast/cast-button", () => ({
    CastButton: ({ source, title }: { source: { kind: string; path?: string; live?: boolean }; title: string }) => (
        <i data-cast={JSON.stringify({ ...source, title })} />
    )
}));
vi.mock("@/components/i18n/client-namespaces", () => ({
    ClientMessages: ({ children }: { children: React.ReactNode }) => <>{children}</>
}));

const { MediaPlayer, castFrom } = await import("@/components/media-player");

afterEach(() => {
    cleanup();
    built = null;
});

describe("the keys it answers to", () => {
    it("leaves the space bar to the page it is drawn in", async () => {
        render(<MediaPlayer kind="video" src="/api/chat/attachments/a1" />);
        await waitFor(() => expect(built).not.toBeNull());
        expect(built?.options.keyboard).toEqual({ focused: true, global: false });
    });

    it("takes it for a player that is the screen", async () => {
        render(<MediaPlayer kind="video" src="/api/chat/attachments/a1" keyboard="global" />);
        await waitFor(() => expect(built).not.toBeNull());
        expect(built?.options.keyboard).toEqual({ focused: true, global: true });
    });
});

describe("moving on to the next file", () => {
    it("swaps the video without taking the page down", async () => {
        const view = render(<MediaPlayer kind="video" src="/api/drive/a.mp4" />);
        await waitFor(() => expect(built).not.toBeNull());
        expect(view.container.querySelector(".plyr > video")).not.toBeNull();
        built = null;
        expect(() =>
            view.rerender(<MediaPlayer kind="video" src="/api/drive/b.mp4" />)
        ).not.toThrow();
        await waitFor(() => expect(built).not.toBeNull());
        const videos = view.container.querySelectorAll("video");
        expect(videos).toHaveLength(1);
        expect(videos[0]?.getAttribute("src")).toBe("/api/drive/b.mp4");
    });
});

describe("saving what it is playing", () => {
    it("offers it where the screen said it may be saved", async () => {
        render(
            <MediaPlayer
                kind="video"
                src="/api/chat/attachments/a1"
                download="/api/chat/attachments/a1?download=1"
            />
        );
        await waitFor(() => expect(built).not.toBeNull());
        expect(built?.options.controls).toContain("download");
        // Pointed somewhere other than what is being played: one is served to be
        // played and the other as a file to save.
        expect(built?.options.urls).toEqual({
            download: "/api/chat/attachments/a1?download=1"
        });
    });

    it("offers nothing of the sort otherwise", async () => {
        render(<MediaPlayer kind="video" src="/api/chat/attachments/a1" />);
        await waitFor(() => expect(built).not.toBeNull());
        expect(built?.options.controls).not.toContain("download");
        expect(built?.options.urls).toBeUndefined();
    });
});

describe("what it stores about the person watching", () => {
    it("stores nothing", async () => {
        // A file on their own instance. There is no session to remember here and
        // nothing worth writing down about who watched what.
        render(<MediaPlayer kind="video" src="/api/chat/attachments/a1" />);
        await waitFor(() => expect(built).not.toBeNull());
        expect(built?.options.storage).toEqual({ enabled: false });
    });
});

describe("play on a TV", () => {
    it("is on every video served from Polaris, cast as that route without the start offset", () => {
        const { container } = render(
            <MediaPlayer src="/api/home/clips/c1/video#t=12" kind="video" name="Garage" />
        );
        const cast = container.querySelector("[data-cast]");
        expect(JSON.parse(cast?.getAttribute("data-cast") ?? "{}")).toEqual({
            kind: "app",
            path: "/api/home/clips/c1/video",
            live: false,
            title: "Garage"
        });
    });

    it("is not offered on a restricted player, an address a TV could not fetch, or when taken away", () => {
        const restricted = render(<MediaPlayer src="/api/home/clips/c1/video" kind="video" restricted />);
        expect(restricted.container.querySelector("[data-cast]")).toBeNull();
        cleanup();
        const blob = render(<MediaPlayer src="blob:local/abc" kind="video" />);
        expect(blob.container.querySelector("[data-cast]")).toBeNull();
        cleanup();
        const off = render(<MediaPlayer src="/api/home/clips/c1/video" kind="video" cast={null} />);
        expect(off.container.querySelector("[data-cast]")).toBeNull();
    });

    it("reads a source as a route only when it is one", () => {
        expect(castFrom("/api/drive/download?c=1&p=a.mp4", "a", false)?.source).toEqual({
            kind: "app",
            path: "/api/drive/download?c=1&p=a.mp4",
            live: false
        });
        expect(castFrom("https://elsewhere.example/v.mp4", "v", false)).toBeNull();
        expect(castFrom("/api/../secret", "x", false)?.source.kind ?? null).not.toBe("drive");
    });
});

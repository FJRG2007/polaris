// @vitest-environment jsdom

/**
 * A link card's picture opens full size in the conversation's own viewer, and
 * holds its place while it loads.
 *
 * Rendered with the real viewer rather than a spy, because the promise is the
 * whole round trip: press the picture, the viewer is open on that picture with
 * its name as the alt text, Escape closes it. The room the picture takes is
 * asserted before it has loaded, which is when a page would otherwise jump.
 */

import { useState } from "react";
import { MessagesWrapper } from "../setup/i18n";
import { LinkCard } from "@/app/(app)/chat/link-card";
import { ReservedImage } from "@/components/reserved-image";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageViewer, type ViewedImage } from "@/components/image-viewer";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

function steamPreview() {
    return {
        id: "p1",
        url: "https://store.example.test/app/1/Example_Game/",
        target: null,
        title: "Example Game",
        author: "",
        accent: null,
        siteName: "Game store",
        hasImage: true,
        description: "A game used as fixture data",
        steam: {
            kind: "steam" as const,
            appId: 1,
            free: false,
            comingSoon: false,
            releaseDate: "",
            price: { final: "9,99", initial: "", discount: 0 },
            recommendations: 10
        }
    } as unknown as Parameters<typeof LinkCard>[0]["preview"];
}

function pagePreview() {
    return {
        ...steamPreview(),
        url: "https://example.test/article",
        title: "An article",
        steam: null
    };
}

/** A conversation's worth of wiring: the card, and the viewer it opens into. */
function Conversation({ preview }: { preview: Parameters<typeof LinkCard>[0]["preview"] }) {
    const [viewing, setViewing] = useState<ViewedImage | null>(null);
    return (
        <>
            <LinkCard
                preview={preview}
                onOpenImage={(image) => setViewing({ ...image, messageId: "m1" })}
            />
            <ImageViewer image={viewing} onClose={() => setViewing(null)} />
        </>
    );
}

describe("a link card's picture", () => {
    it("opens full size in the viewer and closes on Escape", () => {
        render(<Conversation preview={steamPreview()} />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("dialog")).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Open Example Game" }));
        const viewer = screen.getByRole("dialog");
        expect(viewer.getAttribute("aria-label")).toBe("Example Game");
        const big = viewer.querySelector("img[alt='Example Game']");
        expect(big?.getAttribute("src")).toBe("/api/chat/links/p1/image");

        act(() => {
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
            vi.runAllTimers();
        });
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("opens from an ordinary card too, whose title still links to the page", () => {
        render(<Conversation preview={pagePreview()} />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("link").getAttribute("href")).toBe("https://example.test/article");
        // The picture is not inside the link: pressing it opens the viewer.
        const open = screen.getByRole("button", { name: "Open An article" });
        expect(open.closest("a")).toBeNull();
        fireEvent.click(open);
        expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("An article");
    });

    it("stays part of the link where there is no viewer", () => {
        const { container } = render(<LinkCard preview={steamPreview()} />, {
            wrapper: MessagesWrapper
        });
        expect(screen.queryByRole("button")).toBeNull();
        expect(container.querySelector("img")?.closest("a")?.getAttribute("href")).toBe(
            "https://store.example.test/app/1/Example_Game/"
        );
    });

    it("holds the store picture's room before it loads, then shows it", () => {
        const { container } = render(<LinkCard preview={steamPreview()} />, {
            wrapper: MessagesWrapper
        });
        const frame = container.querySelector("[data-image-state]")!;
        expect(frame.getAttribute("data-image-state")).toBe("loading");
        expect(frame.className).toContain("aspect-[460/215]");
        expect(frame.className).toContain("w-full");
        expect(frame.querySelector(".animate-pulse")).toBeTruthy();

        fireEvent.load(frame.querySelector("img")!);
        expect(frame.getAttribute("data-image-state")).toBe("ready");
        expect(frame.querySelector(".animate-pulse")).toBeNull();
    });

    it("keeps the frame and says so when the picture fails", () => {
        const { container } = render(<LinkCard preview={pagePreview()} />, {
            wrapper: MessagesWrapper
        });
        const frame = container.querySelector("[data-image-state]")!;
        expect(frame.className).toContain("size-16");
        fireEvent.error(frame.querySelector("img")!);
        expect(frame.getAttribute("data-image-state")).toBe("failed");
        expect(frame.querySelector("img")).toBeNull();
        expect(screen.getByRole("img", { name: "This image did not load" })).toBeTruthy();
        expect(frame.className).toContain("size-16");
    });
});

describe("a picture with a known size", () => {
    it("is framed at its own shape before a byte of it arrives", () => {
        const { container } = render(
            <ReservedImage
                src="/a.png"
                alt="A picture"
                width={1200}
                height={630}
                box="h-40 w-56"
                className="w-80"
            />,
            { wrapper: MessagesWrapper }
        );
        const frame = container.querySelector<HTMLElement>("[data-image-state]")!;
        expect(frame.style.aspectRatio).toBe("1200 / 630");
        // The fallback box is only for a picture whose size is not known.
        expect(frame.className).not.toContain("h-40");
        expect(frame.className).toContain("w-80");
        expect(frame.querySelector("img")?.getAttribute("alt")).toBe("A picture");
    });
});

// @vitest-environment jsdom
import { StoryPlayer, useHoldSlide } from "@/app/(app)/year/story-player";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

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
const slides = ["one", "two", "three"].map((id) => ({
    id,
    colors: ["#000000", "#111111"] as const,
    node: <p>{id}</p>
}));

const capture = vi.fn();
Element.prototype.setPointerCapture = capture;
afterEach(() => {
    cleanup();
    capture.mockClear();
});

const key = (name: string) => fireEvent.keyDown(document.body, { key: name });
const at = () => screen.getByRole("img").getAttribute("aria-label");

describe("the story", () => {
    it("moves with the arrows, the space bar and the buttons, and stops at both ends", () => {
        render(<StoryPlayer slides={slides} labels={labels} onClose={() => {}} />);
        key("ArrowLeft");
        expect(at()).toBe("1/3");
        key("ArrowRight");
        key(" ");
        key("ArrowRight");
        expect(at()).toBe("3/3");
        fireEvent.click(screen.getByRole("button", { name: "Previous" }));
        expect(at()).toBe("2/3");
        expect(screen.getByText("two")).toBeTruthy();
    });

    it("leaves on Escape and on the close button", () => {
        const onClose = vi.fn();
        render(<StoryPlayer slides={slides} labels={labels} onClose={onClose} />);
        key("Escape");
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it("leaves the keys to a dialog that is open over it", () => {
        const onClose = vi.fn();
        render(<StoryPlayer slides={slides} labels={labels} onClose={onClose} locked />);
        key("ArrowRight");
        key("Escape");
        expect(at()).toBe("1/3");
        expect(onClose).not.toHaveBeenCalled();
    });

    it("is a dialog that holds the focus, so the page under it is out of reach", () => {
        render(
            <>
                <button type="button">Behind</button>
                <StoryPlayer slides={slides} labels={labels} onClose={() => {}} />
            </>
        );
        const story = screen.getByRole("dialog", { name: "Story" });
        expect(document.activeElement).toBe(story);
        expect(screen.queryByRole("button", { name: "Behind" })).toBeNull();
        screen.getByText("Behind").focus();
        expect(story.contains(document.activeElement)).toBe(true);
    });

    it("moves on with a tap, but not one on something to read", () => {
        const reading = [
            { ...slides[0]!, node: <p data-interactive>chart</p> },
            ...slides.slice(1)
        ];
        render(<StoryPlayer slides={reading} labels={labels} onClose={() => {}} />);
        const tap = (element: Element) => {
            fireEvent.pointerDown(element, { clientX: 10 });
            fireEvent.pointerUp(element, { clientX: 10 });
        };
        const chart = screen.getByText("chart");
        tap(chart);
        expect(at()).toBe("1/3");
        tap(chart.parentElement!);
        expect(at()).toBe("2/3");
    });

    it("keeps hold of a press that leaves the story, and ignores any other button", () => {
        render(<StoryPlayer slides={slides} labels={labels} onClose={() => {}} />);
        const stage = screen.getByText("one").closest(".cursor-pointer")!;
        fireEvent.pointerDown(stage, { clientX: 200, pointerId: 7, button: 2 });
        expect(capture).not.toHaveBeenCalled();
        fireEvent.pointerDown(stage, { clientX: 200, pointerId: 7 });
        expect(capture).toHaveBeenCalledWith(7);
        expect(capture.mock.contexts[0]).toBe(stage);
        fireEvent.pointerUp(stage, { clientX: -300, pointerId: 7 });
        expect(at()).toBe("2/3");
    });

    it("waits while a slide is being read, and goes on after it", () => {
        const Reading = () => {
            useHoldSlide(true);
            return <p>reading</p>;
        };
        const held = [{ ...slides[0]!, node: <Reading /> }, ...slides.slice(1)];
        render(<StoryPlayer slides={held} labels={labels} onClose={() => {}} />);
        const pause = () => screen.queryByRole("button", { name: "Pause" });
        expect(pause()).toBeNull();
        key("ArrowRight");
        expect(pause()).toBeTruthy();
    });
});

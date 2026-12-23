// @vitest-environment jsdom
import { StoryPlayer } from "@/app/(app)/year/story-player";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const labels = {
    story: "Story",
    close: "Close",
    next: "Next",
    previous: "Previous",
    pause: "Pause",
    play: "Play",
    progress: (current: number, total: number) => `${current}/${total}`
};
const slides = ["one", "two", "three"].map((id) => ({ id, colors: ["#000000", "#111111"] as const, node: <p>{id}</p> }));

afterEach(cleanup);

const key = (name: string) => fireEvent.keyDown(window, { key: name });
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
});

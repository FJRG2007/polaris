// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// Words stand in as their keys plus the values, so a test reads which sentence was chosen.
vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key} ${JSON.stringify(values)}` : key
}));
// The canvas drawing is the renderer's own; here it only says which page it is.
vi.mock("next/dynamic", () => ({
    default: () => (props: { slide: { id: string }; width: number }) => (
        <div data-testid="drawn" data-width={props.width}>
            {props.slide.id}
        </div>
    )
}));
vi.mock("@polaris/genoffice-slides/images", () => ({
    collectImageUrls: () => [],
    createImageLoader: () => ({ load: () => undefined, dispose: () => undefined })
}));

const { PptxView } = await import("@/app/(app)/drive/viewer/pptx-view");
const { ShortcutsProvider } = await import("@polaris/ui");

const WIDTH = 360;
const slides = Array.from({ length: 6 }, (_, at) => ({
    id: `page-${at + 1}`,
    widthPx: 1280,
    heightPx: 720,
    nodes: []
}));

beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
        configurable: true,
        get: () => WIDTH
    });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    globalThis.ResizeObserver = class {
        observe() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
    HTMLElement.prototype.scrollTo = vi.fn();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
            String(url).startsWith("/api/drive/slides")
                ? new Response(JSON.stringify({ slides }))
                : new Response(new Uint8Array([1, 2, 3]))
        )
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

async function open() {
    render(<PptxView src="/deck.pptx" />);
    // Drawn once the row is measured, which is after the first paint.
    await screen.findAllByTestId("drawn");
    return screen.findByText("1 / 6");
}

describe("the presentation viewer on a phone", () => {
    it("lays every page in a row that snaps one to the screen, and draws only the one in view and its neighbor", async () => {
        await open();
        const track = document.querySelector<HTMLElement>("[data-slide-track]")!;
        expect(track.className).toContain("snap-x");
        expect(track.className).toContain("snap-mandatory");
        expect(track.className).toContain("overflow-x-auto");
        expect(track.children).toHaveLength(6);
        expect((await screen.findAllByTestId("drawn")).map((node) => node.textContent)).toEqual([
            "page-1",
            "page-2"
        ]);
    });

    it("follows a swipe: the counter, the strip and the drawn pages move to where the finger left the row", async () => {
        await open();
        const track = document.querySelector<HTMLElement>("[data-slide-track]")!;
        await act(async () => {
            track.scrollLeft = WIDTH * 3;
            fireEvent.scroll(track);
        });
        expect(screen.getByText("4 / 6")).toBeTruthy();
        expect(screen.getAllByTestId("drawn").map((node) => node.textContent)).toEqual([
            "page-3",
            "page-4",
            "page-5"
        ]);
        expect(screen.getByLabelText('pptx.slideN {"n":4}').getAttribute("aria-current")).toBe(
            "true"
        );
    });

    it("moves the row itself for the buttons and the keys, so a swipe afterwards starts from the right page", async () => {
        await open();
        fireEvent.click(screen.getByLabelText("pptx.nextSlide"));
        expect(HTMLElement.prototype.scrollTo).toHaveBeenLastCalledWith({
            left: WIDTH,
            behavior: "smooth"
        });
        expect(screen.getByText("2 / 6")).toBeTruthy();
        fireEvent.click(screen.getByLabelText('pptx.slideN {"n":6}'));
        expect(HTMLElement.prototype.scrollTo).toHaveBeenLastCalledWith({
            left: WIDTH * 5,
            behavior: "auto"
        });
        expect(screen.getByText("6 / 6")).toBeTruthy();
    });

    it("keeps a page sideways on a phone short enough for the controls to stay on screen", async () => {
        Object.defineProperty(window, "innerHeight", { configurable: true, value: 300 });
        await open();
        const frame = (await screen.findAllByTestId("drawn"))[0]!.parentElement!;
        // 300 * 0.75 * 16/9 = 400, wider than the row, so the row's width wins...
        expect(frame.style.width).toBe(`${WIDTH}px`);
        cleanup();
        Object.defineProperty(window, "innerHeight", { configurable: true, value: 200 });
        await open();
        // ...and at 200 high the page is 266 wide, not 360.
        expect((await screen.findAllByTestId("drawn"))[0]!.parentElement!.style.width).toBe(
            "266px"
        );
    });
});

describe("presenting a .pptx", () => {
    const counter = () =>
        document.querySelector('[role="dialog"] [aria-live="polite"]')?.textContent;

    it("starts from the slide in view, takes a remote's keys, and leaves the viewer on the slide it ended on", async () => {
        await open();
        fireEvent.click(screen.getByLabelText("pptx.nextSlide"));
        fireEvent.click(screen.getByText("pptx.present"));
        const show = await screen.findByRole("dialog");
        expect(counter()).toBe("2 / 6");
        fireEvent.keyDown(show, { key: "PageDown" });
        expect(counter()).toBe("3 / 6");
        fireEvent.keyDown(show, { key: "l" });
        expect(document.querySelector("[data-laser]")).toBeTruthy();
        fireEvent.keyDown(show, { key: "b" });
        expect(screen.getByLabelText("pptx.blackScreen")).toBeTruthy();
        fireEvent.keyDown(show, { key: "Escape" });
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.getByText("3 / 6")).toBeTruthy();
    });

    it("starts on F5 from the first slide and on Shift+F5 from the current one", async () => {
        await open();
        fireEvent.click(screen.getByLabelText('pptx.slideN {"n":4}'));
        fireEvent.keyDown(window, { key: "F5", shiftKey: true });
        await screen.findByRole("dialog");
        expect(counter()).toBe("4 / 6");
        fireEvent.click(screen.getByLabelText("pptx.endShow"));
        fireEvent.keyDown(window, { key: "F5" });
        await screen.findByRole("dialog");
        expect(counter()).toBe("1 / 6");
    });

    it("answers the keys the account moved the slide shortcuts to", async () => {
        render(
            <ShortcutsProvider overrides={{ "viewer.nextSlide": ["j"] }}>
                <PptxView src="/deck.pptx" />
            </ShortcutsProvider>
        );
        await screen.findByText("1 / 6");
        fireEvent.click(screen.getByText("pptx.present"));
        const show = await screen.findByRole("dialog");
        fireEvent.keyDown(show, { key: "j" });
        expect(counter()).toBe("2 / 6");
        fireEvent.keyDown(show, { key: "PageDown" });
        expect(counter()).toBe("3 / 6");
    });

    it("leaves the end screen on any key", async () => {
        await open();
        fireEvent.click(screen.getByText("pptx.present"));
        const show = await screen.findByRole("dialog");
        fireEvent.keyDown(show, { key: "End" });
        fireEvent.keyDown(show, { key: "PageDown" });
        expect(screen.getByText("pptx.endOfShow")).toBeTruthy();
        fireEvent.keyDown(show, { key: "Shift" });
        expect(screen.queryByRole("dialog")).toBeTruthy();
        fireEvent.keyDown(show, { key: "a" });
        expect(screen.queryByRole("dialog")).toBeNull();
    });
});

describe("presenting from the full-screen viewer", () => {
    // The browser's own stack: leaving one goes back to the one under it.
    let stack: Element[] = [];
    const moved = () => document.dispatchEvent(new Event("fullscreenchange"));

    beforeEach(() => {
        stack = [];
        Object.defineProperty(document, "fullscreenEnabled", { configurable: true, value: true });
        Object.defineProperty(document, "fullscreenElement", {
            configurable: true,
            get: () => stack.at(-1) ?? null
        });
        document.exitFullscreen = async () => {
            stack.pop();
            moved();
        };
        HTMLElement.prototype.requestFullscreen = async function (this: HTMLElement) {
            stack.push(this);
            moved();
        };
    });

    afterEach(() => {
        Reflect.deleteProperty(document, "fullscreenEnabled");
        Reflect.deleteProperty(document, "fullscreenElement");
        Reflect.deleteProperty(document, "exitFullscreen");
        Reflect.deleteProperty(HTMLElement.prototype, "requestFullscreen");
    });

    it("never nests the show in the viewer's full screen, so leaving it keeps the show in the window", async () => {
        await open();
        await act(async () => fireEvent.click(screen.getByLabelText("pptx.fullScreen")));
        expect(stack).toHaveLength(1);
        await act(async () => fireEvent.click(screen.getByText("pptx.present")));
        const show = await screen.findByRole("dialog");
        expect(stack).toEqual([show]);
        await act(async () => fireEvent.click(screen.getByLabelText("pptx.exitFullScreen")));
        expect(stack).toEqual([]);
        expect(screen.queryByRole("dialog")).toBe(show);
    });
});

describe("the size a page is drawn at", () => {
    const widths = () => screen.getAllByTestId("drawn").map((node) => Number(node.dataset.width));

    it("fits beside the toolbar and the strip in the box that scrolls", async () => {
        const rect = vi
            .spyOn(HTMLElement.prototype, "getBoundingClientRect")
            .mockImplementation(function (this: HTMLElement) {
                const track = this.hasAttribute("data-slide-track");
                const last = this.parentElement?.lastElementChild === this;
                // 130 of toolbar, strip and gaps around a row 170 high.
                return { top: 0, bottom: last ? 300 : 40, height: track ? 170 : 40 } as DOMRect;
            });
        Object.defineProperty(HTMLElement.prototype, "clientHeight", {
            configurable: true,
            get: () => 280
        });
        Object.defineProperty(window, "innerHeight", { configurable: true, value: 300 });
        try {
            render(
                <div style={{ overflowY: "auto" }}>
                    <PptxView src="/deck.pptx" />
                </div>
            );
            await screen.findAllByTestId("drawn");
            // 280 - 130 = 150 high.
            expect(widths()[0]).toBe(266);
        } finally {
            rect.mockRestore();
            Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
        }
    });

    it("paints only the page in view at the zoomed size, and never past the canvas limit", async () => {
        await open();
        for (let press = 0; press < 4; press++)
            fireEvent.click(screen.getByLabelText("pptx.zoomIn"));
        expect(widths()).toEqual([WIDTH * 3, WIDTH]);
        cleanup();
        vi.stubGlobal("devicePixelRatio", 8);
        await open();
        for (let press = 0; press < 4; press++)
            fireEvent.click(screen.getByLabelText("pptx.zoomIn"));
        expect(widths()).toEqual([480, WIDTH]);
    });
});

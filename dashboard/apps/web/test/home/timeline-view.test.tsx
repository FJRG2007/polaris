// @vitest-environment jsdom

/**
 * What the timeline draws and does: a lane for a camera that keeps nothing says
 * so, and pressing a track plays the recording that holds that moment.
 */

import "@/components/app-host/client";
import { registerAppShortcuts } from "@polaris/core";
import places from "@polaris-app/places/package.json";
import type { TimelineLane } from "@polaris-app/places/src/lib/timeline";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TimelineView } from "@polaris-app/places/src/screens/timeline/timeline-view";

const noon = new Date(2026, 11, 21, 12, 0, 0).getTime();
let lanes: TimelineLane[] = [];

const { deleteClips, around } = vi.hoisted(() => ({
    deleteClips: vi.fn(async (_input: unknown): Promise<{ error?: string }> => ({})),
    around: vi.fn()
}));

vi.mock("@polaris-app/places/src/screens/actions", () => ({
    listCamerasAction: async () => ({
        cameras: [
            { id: "front", name: "Front door" },
            { id: "yard", name: "Yard" }
        ]
    }),
    listPeopleAction: async () => ({ people: [] }),
    listPlaceZoneNamesAction: async () => ({ zones: [] }),
    listEventsAction: async () => ({ events: [] }),
    neighborEventAction: async () => ({ event: null }),
    exportRangeAction: async () => ({ clips: [] }),
    timelineAction: async () => ({ lanes }),
    deleteClipsAction: (input: unknown) => deleteClips(input),
    clipsAroundAction: (input: unknown) => around(input),
    deleteEventAction: async () => ({})
}));

// The app's own keys, as the host registers them from its manifest.
const { shortcuts } = places.polaris.integrations;
registerAppShortcuts([
    {
        app: "places",
        list: shortcuts.list,
        definitions: shortcuts.actions.map((action) => ({
            id: action.id,
            scope: action.scope,
            group: action.group,
            defaults: action.defaults,
            fixed: (action as { fixed?: string[] }).fixed,
            label: action.label["en-US"]
        }))
    }
] as unknown as Parameters<typeof registerAppShortcuts>[0]);

beforeAll(() => {
    class Pointer extends MouseEvent {}
    (window as unknown as { PointerEvent: unknown }).PointerEvent = Pointer;
    Element.prototype.setPointerCapture = () => undefined;
    Element.prototype.getBoundingClientRect = () =>
        ({
            left: 0,
            top: 0,
            width: 1000,
            height: 32,
            right: 1000,
            bottom: 32,
            x: 0,
            y: 0
        }) as DOMRect;
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
        observe() {}
        disconnect() {}
        unobserve() {}
    };
});

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(noon);
    lanes = [
        {
            cameraId: "front",
            name: "Front door",
            recording: "continuous",
            clips: [
                {
                    id: "clip-1",
                    start: new Date(2026, 11, 21, 6, 0).getTime(),
                    end: new Date(2026, 11, 21, 6, 5).getTime(),
                    reason: "continuous"
                }
            ],
            events: []
        },
        { cameraId: "yard", name: "Yard", recording: "off", clips: [], events: [] }
    ];
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

async function press(track: HTMLElement, clientX: number) {
    await act(async () => {
        fireEvent.pointerDown(track, { clientX, pointerId: 1 });
        fireEvent.pointerUp(track, { clientX, pointerId: 1 });
    });
}

describe("the timeline", () => {
    it("says a camera that records nothing is not recording, instead of looking quiet", async () => {
        render(<TimelineView />);
        expect(await screen.findByText("Recording is off for this camera.")).toBeDefined();
        expect(screen.queryByText("Nothing recorded in this stretch.")).toBeNull();
    });

    it("plays the recording under the pressed moment", async () => {
        const { container } = render(<TimelineView />);
        await screen.findByText("Front door");
        // The window is midnight to noon, so x = 505 of 1000 is 06:03:36, 216 s into the clip.
        await press(container.querySelectorAll<HTMLElement>("[data-track]")[0]!, 505);
        const video = await waitFor(() => {
            const found = container.querySelector("video");
            expect(found?.getAttribute("src")).toBe("/api/home/clips/clip-1/video");
            return found!;
        });
        // A clip that knows its length; one that does not is measured first.
        Object.defineProperty(video, "duration", { value: 300 });
        fireEvent.loadedMetadata(video);
        expect(video.currentTime).toBe(216);
    });

    it("explains a press on a gap and plays what comes next", async () => {
        const { container } = render(<TimelineView />);
        await screen.findByText("Front door");
        // 03:00, before the only recording.
        await press(container.querySelectorAll<HTMLElement>("[data-track]")[0]!, 250);
        expect(screen.getByText(/Nothing was recorded at that moment/)).toBeDefined();
        await waitFor(() =>
            expect(container.querySelector("video")?.getAttribute("src")).toContain("clip-1")
        );
    });
});

/** Three recordings on the first camera, so a range has something to span. */
function three(kept = "") {
    const clip = (id: string, hour: number) => ({
        id,
        start: new Date(2026, 11, 21, hour, 0).getTime(),
        end: new Date(2026, 11, 21, hour, 30).getTime(),
        reason: "continuous",
        cause: null,
        pinned: id === kept
    });
    lanes = [{ ...lanes[0]!, clips: [clip("a", 2), clip("b", 5), clip("c", 8)] }, lanes[1]!];
}

const clipButton = (container: HTMLElement, id: string) =>
    container.querySelector<HTMLButtonElement>(`[data-clip-id="${id}"]`)!;
const pressed = (container: HTMLElement) =>
    [...container.querySelectorAll('[data-clip-id][aria-pressed="true"]')].map((node) =>
        node.getAttribute("data-clip-id")
    );

describe("recordings as clips", () => {
    it("toggles with Ctrl, takes a range with Shift, everything with Ctrl+A", async () => {
        three();
        const { container } = render(<TimelineView />);
        await screen.findByText("Front door");
        await press(clipButton(container, "a"), 200);
        expect(pressed(container)).toEqual(["a"]);
        fireEvent.click(clipButton(container, "c"), { shiftKey: true });
        expect(pressed(container)).toEqual(["a", "b", "c"]);
        fireEvent.click(clipButton(container, "b"), { ctrlKey: true });
        expect(pressed(container)).toEqual(["a", "c"]);
        fireEvent.keyDown(clipButton(container, "a"), { key: "Escape" });
        expect(pressed(container)).toEqual([]);
        fireEvent.keyDown(clipButton(container, "a"), { key: "a", ctrlKey: true });
        expect(pressed(container)).toEqual(["a", "b", "c"]);
    });

    it("deletes after the dialog, leaves kept ones, and puts them back if refused", async () => {
        three("c");
        deleteClips.mockResolvedValueOnce({ error: "No." });
        const { container } = render(<TimelineView canManage />);
        await screen.findByText("Front door");
        fireEvent.keyDown(clipButton(container, "a"), { key: "a", ctrlKey: true });
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        expect(deleteClips).not.toHaveBeenCalled();
        const buttons = screen.getAllByRole("button", { name: "Delete", hidden: true });
        await act(async () => {
            fireEvent.click(buttons[buttons.length - 1]!);
        });
        expect(deleteClips).toHaveBeenCalledWith({ ids: ["a", "b"] });
        expect(screen.getByText("No.")).toBeDefined();
        expect(clipButton(container, "a")).not.toBeNull();
    });

    it("offers no delete to somebody who may only watch", async () => {
        three();
        const { container } = render(<TimelineView />);
        await screen.findByText("Front door");
        fireEvent.keyDown(clipButton(container, "a"), { key: "a", ctrlKey: true });
        expect(screen.getByText("3 selected")).toBeDefined();
        expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
        fireEvent.contextMenu(clipButton(container, "a"));
        expect(await screen.findByRole("menuitem", { name: /Download/ })).toBeDefined();
        expect(screen.queryByRole("menuitem", { name: /Delete/ })).toBeNull();
    });

    it("zooms with Ctrl+wheel and reserves the player's shape", async () => {
        const { container } = render(<TimelineView />);
        await screen.findByText("Front door");
        const box = container.querySelector<HTMLElement>("[data-player-box]")!;
        expect(box.style.aspectRatio).toContain("1.77");
        const badge = () => screen.getByTitle("How much time the tracks show").textContent;
        const before = badge();
        await act(async () => {
            fireEvent.wheel(container.querySelector("[data-ruler]")!, {
                ctrlKey: true,
                deltaY: -50,
                clientX: 500
            });
        });
        expect(badge()).not.toBe(before);
    });
});

describe("a lane too dense to send clip by clip", () => {
    const at = (hour: number, minute = 0) => new Date(2026, 11, 21, hour, minute).getTime();

    beforeEach(() => {
        const span = {
            id: "first",
            start: at(6),
            end: at(11),
            reason: "motion",
            cause: null,
            pinned: false,
            count: 900,
            kept: 0,
            lastStart: at(10, 59)
        };
        lanes = [{ ...lanes[0]!, dense: true, clips: [span] }, lanes[1]!];
        around.mockResolvedValue({
            cameras: [
                {
                    cameraId: "front",
                    from: at(8),
                    to: at(12),
                    partial: false,
                    clips: [{ id: "real", start: at(9), end: at(9, 1), reason: "motion" }]
                }
            ]
        });
    });

    it("plays the real recording of the pressed moment, not the span", async () => {
        const { container } = render(<TimelineView />);
        await screen.findByText("Front door");
        // x = 750 of 1000 over midnight to noon is 09:00.
        await press(container.querySelectorAll<HTMLElement>("[data-track]")[0]!, 750);
        await waitFor(() =>
            expect(container.querySelector("video")?.getAttribute("src")).toBe(
                "/api/home/clips/real/video"
            )
        );
        expect(around).toHaveBeenCalledWith({ at: at(9), cameraIds: ["front"] });
    });

    it("deletes everything a span stands for", async () => {
        deleteClips.mockClear();
        const { container } = render(<TimelineView canManage />);
        await screen.findByText("Front door");
        fireEvent.keyDown(clipButton(container, "first"), { key: "a", ctrlKey: true });
        expect(screen.getByText("900 selected")).toBeDefined();
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        const buttons = screen.getAllByRole("button", { name: "Delete", hidden: true });
        await act(async () => {
            fireEvent.click(buttons[buttons.length - 1]!);
        });
        expect(deleteClips).toHaveBeenCalledWith({
            ranges: [{ cameraId: "front", from: at(6), to: at(10, 59) }]
        });
    });
});

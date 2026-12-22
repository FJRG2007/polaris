// @vitest-environment jsdom

/**
 * What the timeline draws and does: a lane for a camera that keeps nothing says
 * so, and pressing a track plays the recording that holds that moment.
 */

import "@/components/app-host/client";
import type { TimelineLane } from "@polaris-app/places/src/lib/timeline";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TimelineView } from "@polaris-app/places/src/screens/timeline/timeline-view";

const noon = new Date(2026, 11, 21, 12, 0, 0).getTime();
let lanes: TimelineLane[] = [];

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
    timelineAction: async () => ({ lanes })
}));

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
        await press(container.querySelectorAll<HTMLElement>(".touch-none")[0]!, 505);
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
        await press(container.querySelectorAll<HTMLElement>(".touch-none")[0]!, 250);
        expect(screen.getByText(/Nothing was recorded at that moment/)).toBeDefined();
        await waitFor(() =>
            expect(container.querySelector("video")?.getAttribute("src")).toContain("clip-1")
        );
    });
});

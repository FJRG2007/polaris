// @vitest-environment jsdom

/**
 * What the Events screen does when the footage of a moment is not there.
 *
 * Opening an event used to answer "No footage of this moment was kept" and stop.
 * Now it names the reason and carries the button that fixes it - for somebody who
 * may change a camera, and a pointer to whoever can for everybody else.
 */

import type { EventView } from "@polaris-app/places/src/lib/events";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EventsView } from "@polaris-app/places/src/screens/events/events-view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/components/app-host/client";

const calls = {
    switched: [] as unknown[][],
    favorites: [] as unknown[][]
};
let footage: unknown = { reason: "recordingOff" };

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));

vi.mock("@polaris-app/places/src/screens/actions", () => ({
    listCamerasAction: async () => ({ cameras: [] }),
    listPeopleAction: async () => ({ people: [] }),
    listPlaceZoneNamesAction: async () => ({ zones: [] }),
    listEventsAction: async () => ({ events: [event] }),
    momentAction: async () => ({ footage }),
    switchCameraAction: async (...args: unknown[]) => {
        calls.switched.push(args);
        return { camera: { id: "cam" } };
    },
    setEventFavoriteAction: async (...args: unknown[]) => {
        calls.favorites.push(args);
        return {};
    }
}));

const event: EventView = {
    id: "evt",
    cameraId: "cam",
    cameraName: "Indoor Studio Camera",
    at: "2026-12-20T03:12:09.000Z",
    kind: "motion",
    label: null,
    score: null,
    stillKey: null,
    box: null,
    zones: [],
    endedAt: null,
    clipId: null,
    acked: false,
    favorite: false
};

async function opened(canManage: boolean) {
    render(<EventsView canControl canManage={canManage} />);
    const watch = await screen.findByLabelText("Watch the footage");
    await act(async () => {
        fireEvent.click(watch);
    });
}

beforeEach(() => {
    calls.switched = [];
    calls.favorites = [];
    footage = { reason: "recordingOff" };
});
afterEach(cleanup);

describe("an event with no footage", () => {
    it("says why and offers to turn recording on", async () => {
        await opened(true);
        expect(
            screen.getByText(/Recording is off for Indoor Studio Camera/)
        ).toBeDefined();
        await act(async () => {
            fireEvent.click(screen.getByText("Turn on recording on movement"));
        });
        expect(calls.switched).toEqual([["cam", { recording: "motion" }]]);
        expect(screen.getByText(/now records when it detects movement/)).toBeDefined();
    });

    it("offers the settings and not the switch when the camera was unreachable", async () => {
        footage = { reason: "unreachable" };
        await opened(true);
        expect(screen.getByText(/was not answering when this happened/)).toBeDefined();
        expect(screen.getByText("Open camera settings")).toBeDefined();
        expect(screen.queryByText("Turn on recording on movement")).toBeNull();
    });

    it("offers no button to somebody who may not change cameras", async () => {
        await opened(false);
        expect(screen.queryByText("Turn on recording on movement")).toBeNull();
        expect(screen.queryByText("Open camera settings")).toBeNull();
        expect(screen.getByText(/Ask someone who manages this place/)).toBeDefined();
    });

    it("offers nothing to fix when retention removed it", async () => {
        footage = { reason: "expired" };
        await opened(true);
        expect(screen.getByText(/retention period ran out/)).toBeDefined();
        expect(screen.queryByText("Open camera settings")).toBeNull();
    });
});

describe("favorites", () => {
    it("marks the event at once and tells the server", async () => {
        render(<EventsView canControl canManage={false} />);
        const star = await screen.findByLabelText("Keep this one");
        await act(async () => {
            fireEvent.click(star);
        });
        expect(calls.favorites).toEqual([["evt", true]]);
        expect(screen.getByLabelText("Stop keeping this one")).toBeDefined();
    });
});

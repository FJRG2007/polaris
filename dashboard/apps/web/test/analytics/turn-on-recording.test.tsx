// @vitest-environment jsdom

/**
 * The "Turn on" of an empty heatmaps or recordings screen switches the feature on for
 * the site in place, and somebody who cannot edit the site is told who can instead of
 * being offered a button.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const turnOnRecordingAction = vi.fn(async (_input: unknown): Promise<{ error?: string }> => ({}));
vi.mock("../../src/app/(app)/analytics/recording-actions", () => ({
    turnOnRecordingAction: (input: unknown) => turnOnRecordingAction(input)
}));

const { TurnOnRecording } = await import("../../src/app/(app)/analytics/turn-on-recording");

const STATE = { heatmaps: false, replay: false, origin: null, canEdit: true };

afterEach(() => {
    cleanup();
    turnOnRecordingAction.mockClear();
});

describe("turning heatmaps or recordings on from their own screen", () => {
    it("switches the feature on for the site and shows it on", async () => {
        const onOn = vi.fn();
        render(
            <TurnOnRecording
                scope="external"
                siteId="site-1"
                feature="heatmaps"
                state={STATE}
                onOn={onOn}
                label="Turn on"
            />,
            { wrapper: MessagesWrapper }
        );
        fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
        await waitFor(() => expect(onOn).toHaveBeenCalledWith({ ...STATE, heatmaps: true }));
        expect(turnOnRecordingAction).toHaveBeenCalledWith({
            scopeType: "external",
            scopeId: "site-1",
            feature: "heatmaps"
        });
    });

    it("says why when the server refuses, and leaves it off", async () => {
        turnOnRecordingAction.mockResolvedValueOnce({ error: "That is not yours to change." });
        const onOn = vi.fn();
        render(
            <TurnOnRecording
                scope="external"
                siteId="site-1"
                feature="replay"
                state={STATE}
                onOn={onOn}
                label="Turn on"
            />,
            { wrapper: MessagesWrapper }
        );
        fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
        expect(await screen.findByRole("alert")).toBeTruthy();
        expect(screen.getByText("That is not yours to change.")).toBeTruthy();
        expect(onOn).not.toHaveBeenCalled();
    });

    it("tells somebody who cannot edit the site who can, with no button", () => {
        render(
            <TurnOnRecording
                scope="external"
                siteId="site-1"
                feature="heatmaps"
                state={{ ...STATE, canEdit: false }}
                onOn={() => {}}
                label="Turn on"
            />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.queryByRole("button")).toBeNull();
        expect(screen.getByText("Someone who can edit this site can turn it on.")).toBeTruthy();
    });
});

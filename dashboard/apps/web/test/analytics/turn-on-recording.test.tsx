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
const turnOnCollectingAction = vi.fn(async (_input: unknown): Promise<{ error?: string }> => ({}));
vi.mock("../../src/app/(app)/analytics/recording-actions", () => ({
    turnOnRecordingAction: (input: unknown) => turnOnRecordingAction(input),
    turnOnCollectingAction: (input: unknown) => turnOnCollectingAction(input)
}));

const { CollectingOff, TurnOnRecording } = await import("../../src/app/(app)/analytics/turn-on-recording");

const STATE = { heatmaps: false, replay: false, collecting: true, origin: null, canEdit: true };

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
        await waitFor(() => expect(onOn).toHaveBeenCalledWith({ ...STATE, heatmaps: true, collecting: true }));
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

describe("a heatmaps or recordings screen whose site refuses the script's beats", () => {
    const OFF = { ...STATE, heatmaps: true, collecting: false };

    it("says nothing can arrive and turns collecting on in place", async () => {
        const onOn = vi.fn();
        render(<CollectingOff scope="polaris" siteId="" state={OFF} onOn={onOn} />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("status").textContent).toContain("Collecting is off");
        fireEvent.click(screen.getByRole("button", { name: "Turn on collecting" }));
        await waitFor(() => expect(onOn).toHaveBeenCalledWith({ ...OFF, collecting: true }));
        expect(turnOnCollectingAction).toHaveBeenCalledWith({ scopeType: "polaris", scopeId: "" });
    });

    it("shows nothing while collecting is on, or while neither feature is", () => {
        const on = render(<CollectingOff scope="polaris" siteId="" state={{ ...OFF, collecting: true }} onOn={() => {}} />, { wrapper: MessagesWrapper });
        expect(on.container.textContent).toBe("");
        on.unmount();
        const none = render(<CollectingOff scope="polaris" siteId="" state={{ ...STATE, collecting: false }} onOn={() => {}} />, { wrapper: MessagesWrapper });
        expect(none.container.textContent).toBe("");
    });

    it("names who can fix it, with no button, for somebody who cannot edit the site", () => {
        render(<CollectingOff scope="polaris" siteId="" state={{ ...OFF, canEdit: false }} onOn={() => {}} />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("button")).toBeNull();
        expect(screen.getByText("Someone who can edit this site can turn it on.")).toBeTruthy();
    });

    it("keeps it off and says why when the server refuses", async () => {
        turnOnCollectingAction.mockResolvedValueOnce({ error: "Nope." });
        const onOn = vi.fn();
        render(<CollectingOff scope="polaris" siteId="" state={OFF} onOn={onOn} />, { wrapper: MessagesWrapper });
        fireEvent.click(screen.getByRole("button", { name: "Turn on collecting" }));
        expect(await screen.findByText("Nope.")).toBeTruthy();
        expect(onOn).not.toHaveBeenCalled();
    });
});

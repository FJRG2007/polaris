// @vitest-environment jsdom
/**
 * The owner could not find where to switch the basic view, and a touch PC with a
 * mouse never got touch-sized buttons. One store per device: a switch anywhere
 * changes every screen on the page at once, and touch mode lands on <html> so
 * dialogs in portals follow it.
 */

import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useHospitalityMode, useTouchPref, useViewPrefsOnRoot } from "@polaris-app/hospitality/src/screens/view-prefs";

function Mode() {
    const [mode] = useHospitalityMode();
    return <span data-testid="mode">{mode}</span>;
}

function Switches() {
    const [, setMode] = useHospitalityMode();
    const [, setTouch] = useTouchPref();
    useViewPrefsOnRoot();
    return (
        <>
            <button onClick={() => setMode("basic")}>basic</button>
            <button onClick={() => setTouch("on")}>touch-on</button>
            <button onClick={() => setTouch("off")}>touch-off</button>
        </>
    );
}

afterEach(() => cleanup());

describe("hospitality view settings", () => {
    it("switches every screen on the page at once and remembers it on the device", () => {
        render(<><Mode /><Switches /></>);
        expect(screen.getByTestId("mode").textContent).toBe("standard");
        act(() => screen.getByText("basic").click());
        expect(screen.getByTestId("mode").textContent).toBe("basic");
        // A screen opened afterwards starts in the remembered view.
        cleanup();
        render(<Mode />);
        expect(screen.getByTestId("mode").textContent).toBe("basic");
    });

    it("forces touch mode on or off on <html>, and leaves no trace once the page goes", () => {
        const view = render(<Switches />);
        act(() => screen.getByText("touch-on").click());
        expect(document.documentElement.dataset.hospTouch).toBe("on");
        act(() => screen.getByText("touch-off").click());
        expect(document.documentElement.dataset.hospTouch).toBe("off");
        view.unmount();
        expect(document.documentElement.dataset.hospTouch).toBeUndefined();
    });
});

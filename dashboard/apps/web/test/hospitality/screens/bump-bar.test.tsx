// @vitest-environment jsdom
/**
 * The bump bar's own controls, rendered: the "Keys" button opens a dialog
 * that lists each action's keys, "Add" takes the next key pressed and gives
 * it to that action (taking it from whichever action held it), "Reset"
 * returns one action to its default, and "Reset all" does every one - each
 * change is kept on the device (`useKeyMap`, localStorage).
 */

import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));

const { KeysButton, useKeyMap } = await import("@polaris-app/hospitality/src/screens/bump-bar");
const { DEFAULT_KEY_MAP } = await import("@polaris-app/hospitality/src/model/bump-bar");

const kept = new Map<string, string>();

beforeEach(() => {
    kept.clear();
    vi.stubGlobal("localStorage", {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value)
    });
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

/** A host that holds the key map itself, the way the kitchen and pass screens do. */
function Host() {
    const [map, setMap] = useState(DEFAULT_KEY_MAP);
    return <KeysButton map={map} onChange={setMap} />;
}

describe("hospitality bump bar keys", () => {
    it("lists each action's default keys, named for a reader", async () => {
        render(<Host />);
        fireEvent.click(screen.getByRole("button", { name: "kitchen.keys" }));
        expect(screen.getByRole("heading", { name: "kitchen.keysTitle" })).toBeTruthy();
        const bumpRow = screen.getByText("kitchen.keyActions.bump").closest("li")!;
        expect(bumpRow.querySelector("kbd")!.textContent).toBe("Enter");
        // Nothing changed from the defaults yet.
        expect(
            (screen.getByRole("button", { name: "kitchen.keysResetAll" }) as HTMLButtonElement)
                .disabled
        ).toBe(true);
    });

    it("gives the next key pressed to the action being set, taking it from whoever held it", async () => {
        render(<Host />);
        fireEvent.click(screen.getByRole("button", { name: "kitchen.keys" }));
        const bumpRow = screen.getByText("kitchen.keyActions.bump").closest("li")!;
        fireEvent.click(within(bumpRow).getByRole("button", { name: "kitchen.keyAdd" }));
        expect(within(bumpRow).getByRole("button", { name: "kitchen.keyListening" })).toBeTruthy();
        // ArrowRight was "next"'s key; bump takes it over.
        fireEvent.keyDown(window, { key: "ArrowRight" });
        const nextRow = screen.getByText("kitchen.keyActions.next").closest("li")!;
        expect(bumpRow.textContent).toContain("ArrowRight");
        expect(nextRow.textContent).not.toContain("ArrowRight");
        // Reset all is live once anything changed.
        expect(
            (screen.getByRole("button", { name: "kitchen.keysResetAll" }) as HTMLButtonElement)
                .disabled
        ).toBe(false);
    });

    it("resets one action back to its default, and ignores Escape as a key to assign", async () => {
        render(<Host />);
        fireEvent.click(screen.getByRole("button", { name: "kitchen.keys" }));
        const bumpRow = screen.getByText("kitchen.keyActions.bump").closest("li")!;
        fireEvent.click(within(bumpRow).getByRole("button", { name: "kitchen.keyAdd" }));
        fireEvent.keyDown(window, { key: "Escape" });
        // Escape only cancels the listening, it is never assignable.
        expect(within(bumpRow).queryByRole("button", { name: "kitchen.keyListening" })).toBeNull();
        expect(bumpRow.textContent).toContain("Enter");
        fireEvent.click(within(bumpRow).getByRole("button", { name: "kitchen.keyAdd" }));
        fireEvent.keyDown(window, { key: "x" });
        expect(bumpRow.textContent).toContain("X");
        const reset = within(bumpRow).getByRole("button", {
            name: "kitchen.keyReset:kitchen.keyActions.bump"
        }) as HTMLButtonElement;
        expect(reset.disabled).toBe(false);
        fireEvent.click(reset);
        expect(bumpRow.textContent).toContain("Enter");
        expect(bumpRow.textContent).not.toContain("X");
    });
});

describe("hospitality bump bar keys stored on the device", () => {
    function Probe() {
        const [keys] = useKeyMap();
        return <span data-testid="bump-keys">{keys.bump.join(",")}</span>;
    }

    it("reads a stored map back, taking it over the defaults", () => {
        kept.set("hospitality:bumpKeys", JSON.stringify({ ...DEFAULT_KEY_MAP, bump: ["x"] }));
        render(<Probe />);
        expect(screen.getByTestId("bump-keys").textContent).toBe("x");
    });

    it("falls back to the default keys with nothing stored", () => {
        render(<Probe />);
        expect(screen.getByTestId("bump-keys").textContent).toBe(DEFAULT_KEY_MAP.bump.join(","));
    });
});

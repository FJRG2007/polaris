// @vitest-environment jsdom

/**
 * The Controllers screen with a pad connected: it is listed, "press the button
 * you want" saves the change to the account, and a refused save is put back.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ControllersScreen } from "../../../../arcade/src/screens/controllers-screen";

vi.mock("../../../../arcade/src/screens/i18n", () => ({
    useArcadeT: () => (key: string) => key
}));

let pressed: number[] = [];
let accept = true;
const saved: unknown[] = [];

beforeEach(() => {
    pressed = [];
    accept = true;
    saved.length = 0;
    window.localStorage.clear();
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) => {
            if (init?.method !== "PUT") return Response.json({ settings: { families: {} } });
            saved.push(JSON.parse(String(init.body)));
            return new Response(null, { status: accept ? 200 : 500 });
        })
    );
    Object.defineProperty(navigator, "getGamepads", {
        configurable: true,
        value: () => [
            {
                id: "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)",
                index: 0,
                connected: true,
                mapping: "standard",
                axes: [0, 0, 0, 0],
                buttons: Array.from({ length: 17 }, (_, i) => ({
                    pressed: pressed.includes(i),
                    value: pressed.includes(i) ? 1 : 0
                }))
            }
        ]
    });
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

/** Lets a few animation frames and their requests run. */
const frames = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 80))));

async function remapFirstButtonTo(button: number) {
    fireEvent.click(screen.getAllByRole("button", { name: "controllers.remapLabel" })[0]!);
    await frames();
    pressed = [button];
    await frames();
    pressed = [];
    await frames();
}

describe("the Controllers screen", () => {
    it("lists the pad and saves the button pressed for an action", async () => {
        render(<ControllersScreen />);
        await frames();
        expect(screen.getByText("Xbox Wireless Controller")).toBeTruthy();
        await remapFirstButtonTo(2);
        expect(saved).toEqual([{ families: { xbox: { "0": 2, "2": 0 } } }]);
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("puts the mapping back when it cannot be saved", async () => {
        accept = false;
        render(<ControllersScreen />);
        await frames();
        await remapFirstButtonTo(2);
        expect(screen.getByRole("alert").textContent).toBe("controllers.saveFailed");
        const reset = screen.getByRole("button", { name: "controllers.reset" });
        expect((reset as HTMLButtonElement).disabled).toBe(true);
    });
});

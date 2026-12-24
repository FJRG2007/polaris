// @vitest-environment jsdom

/**
 * The composer's permission-mode switch: the mode read from the server at
 * mount, a mode above the administrator's cap offered disabled with the
 * reason, and Bypass asked for once in a dialog before it turns on.
 */

import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const { MessagesWrapper } = await import("../setup/i18n");
const { PermissionModeSwitch } = await import("@/components/polar/permission-mode-switch");

const patches: unknown[] = [];

function mockFetch(state: { mode: string; cap: string }) {
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
            if (init?.method === "PATCH") {
                patches.push(JSON.parse(init.body ?? "{}"));
                return new Response(JSON.stringify(state), { status: 200 });
            }
            return new Response(JSON.stringify(state), { status: 200 });
        })
    );
}

const stored = new Map<string, string>();
let now = 0;

beforeEach(() => {
    patches.length = 0;
    stored.clear();
    // The switch dedupes a server read for 30s across every caller
    // (`loadModeState`'s `shared`), keyed off `Date.now()`: each test moves
    // the clock forward past that window so it never reuses a previous
    // test's mocked answer.
    now += 60_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.stubGlobal("localStorage", {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => void stored.set(key, value),
        removeItem: (key: string) => void stored.delete(key),
        clear: () => stored.clear()
    });
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("the permission mode switch", () => {
    it("shows the mode the server answered, and names the cap on what it rules out", async () => {
        mockFetch({ mode: "ask", cap: "auto" });
        render(
            <MessagesWrapper>
                <PermissionModeSwitch />
            </MessagesWrapper>
        );
        const trigger = await screen.findByRole("button", {
            name: "Change permission mode (Shift+Tab)"
        });
        expect(trigger.textContent).toContain("Ask");

        const user = userEvent.setup();
        await user.click(trigger);
        const bypassItem = await screen.findByRole("menuitem", { name: /^Bypass/ });
        expect(bypassItem.getAttribute("aria-disabled")).toBe("true");
        expect(bypassItem.textContent).toContain("Your administrator allows up to Auto.");
        const autoItem = screen.getByRole("menuitem", { name: /^Auto/ });
        expect(autoItem.getAttribute("aria-disabled")).not.toBe("true");
    });

    it("asks once in a dialog before Bypass turns on, then sends the server exactly that mode", async () => {
        mockFetch({ mode: "ask", cap: "bypass" });
        render(
            <MessagesWrapper>
                <PermissionModeSwitch />
            </MessagesWrapper>
        );
        const trigger = await screen.findByRole("button", {
            name: "Change permission mode (Shift+Tab)"
        });
        const user = userEvent.setup();
        await user.click(trigger);
        await user.click(await screen.findByRole("menuitem", { name: /^Bypass/ }));

        // Picking Bypass asks first: no PATCH yet, no mode change yet.
        expect(await screen.findByText("Turn off every question?")).toBeTruthy();
        expect(patches).toHaveLength(0);
        expect(trigger.textContent).toContain("Ask");

        mockFetch({ mode: "bypass", cap: "bypass" });
        await user.click(screen.getByRole("button", { name: "Turn on Bypass" }));

        await waitFor(() => expect(patches).toEqual([{ mode: "bypass" }]));
        await waitFor(() =>
            expect(
                screen.getByRole("button", { name: "Change permission mode (Shift+Tab)" })
                    .textContent
            ).toContain("Bypass")
        );
    });

    it("rolls a picked mode back and names the failure when the server refuses it", async () => {
        mockFetch({ mode: "ask", cap: "auto" });
        render(
            <MessagesWrapper>
                <PermissionModeSwitch />
            </MessagesWrapper>
        );
        const trigger = await screen.findByRole("button", {
            name: "Change permission mode (Shift+Tab)"
        });
        const user = userEvent.setup();
        await user.click(trigger);

        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response(JSON.stringify({ error: "capped" }), { status: 403 }))
        );
        await user.click(await screen.findByRole("menuitem", { name: /^Auto/ }));

        await waitFor(() => expect(trigger.textContent).toContain("Ask"));
        expect((await screen.findByRole("alert")).textContent).toBe(
            "Couldn't change the mode. Try again."
        );
    });
});

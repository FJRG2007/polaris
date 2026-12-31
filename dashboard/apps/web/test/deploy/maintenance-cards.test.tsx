// @vitest-environment jsdom
/**
 * The maintenance card: the switch is in force at once with what the card holds, a
 * refusal puts it back, and what it claims about visitors is what was looked at.
 */

import { MessagesWrapper } from "../setup/i18n";
import { NO_MAINTENANCE, NO_PAGE } from "@polaris/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

let view: Record<string, unknown> = {};
let saved: { error?: string; seen?: "on" | "off" | null } = {};
const save = vi.fn(async (_id: string, _input: unknown) => saved);

vi.mock("../../src/app/(app)/apps/deploy/maintenance-actions", () => ({
    maintenanceAction: async () => view,
    saveMaintenanceAction: (id: string, input: unknown) => save(id, input),
    saveDownPageAction: async () => ({})
}));

const { MaintenanceCards } = await import("../../src/app/(app)/apps/deploy/maintenance-cards");

const READY = {
    maintenance: NO_MAINTENANCE,
    downPage: NO_PAGE,
    supported: true,
    servedHere: true,
    hasDomains: true,
    yourAddress: "203.0.113.7"
};

afterEach(() => {
    cleanup();
    save.mockClear();
});

async function card(): Promise<HTMLElement> {
    render(
        <MessagesWrapper>
            <MaintenanceCards applicationId="app" canEdit onChanged={() => undefined} />
        </MessagesWrapper>
    );
    return screen.findByRole("switch");
}
const isOn = (toggle: HTMLElement) => toggle.getAttribute("aria-checked");

describe("the maintenance card", () => {
    it("starts it with the words typed, and says what visitors were seen to get", async () => {
        view = READY;
        saved = { seen: "on" };
        const toggle = await card();
        fireEvent.change(screen.getAllByLabelText("Heading")[0]!, {
            target: { value: " Moving house " }
        });
        fireEvent.click(screen.getByRole("button", { name: "Add mine" }));
        fireEvent.click(toggle);
        expect(isOn(toggle)).toBe("true");
        await waitFor(() =>
            expect(save).toHaveBeenCalledWith("app", {
                enabled: true,
                title: "Moving house",
                message: "",
                until: null,
                allow: ["203.0.113.7"]
            })
        );
        expect(await screen.findByText(/visitors see this page/)).toBeTruthy();
    });

    it("goes back when it is refused, with the reason", async () => {
        view = READY;
        saved = { error: "Not allowed" };
        const toggle = await card();
        fireEvent.click(toggle);
        expect(await screen.findByText("Not allowed")).toBeTruthy();
        expect(isOn(toggle)).toBe("false");
    });

    it("waits for an address that is one", async () => {
        view = READY;
        const toggle = await card();
        fireEvent.change(screen.getByLabelText("Addresses that still get in"), {
            target: { value: "example.com" }
        });
        expect(toggle.hasAttribute("disabled")).toBe(true);
        expect(screen.getByText(/example\.com is not an address/)).toBeTruthy();
    });

    it("is over once its end has gone by, and can be started again", async () => {
        view = {
            ...READY,
            maintenance: { ...NO_MAINTENANCE, enabled: true, until: "2020-01-01T00:00:00Z" }
        };
        const toggle = await card();
        expect(isOn(toggle)).toBe("false");
        expect(toggle.hasAttribute("disabled")).toBe(false);
    });

    it("has nothing to show without a domain", async () => {
        view = { ...READY, hasDomains: false };
        const toggle = await card();
        expect(toggle.hasAttribute("disabled")).toBe(true);
        expect(screen.getByText(/Add a domain first/)).toBeTruthy();
    });
});

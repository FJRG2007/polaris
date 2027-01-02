// @vitest-environment jsdom

/** The rules for services, as an administrator changes them. */

import { MessagesWrapper } from "../setup/i18n";
import { NO_RULES } from "@/lib/deploy/service-rules-schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const save = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/admin/security/service-rules-actions", () => ({
    saveServiceRulesAction: save,
    serviceRulesAction: vi.fn()
}));
vi.mock("@/components/use-step-up-gate", () => ({
    useStepUpGate: () => ({ run: (work: () => unknown) => work(), pending: false, panel: null, cancel: () => undefined })
}));

const { ServiceRulesForm } = await import("@/app/(app)/admin/security/service-rules-card");
const none = { services: [], more: false };
const show = (rules = NO_RULES, breaking: unknown = none) =>
    render(<ServiceRulesForm state={{ rules, breaking } as never} />, { wrapper: MessagesWrapper });

const open = () => fireEvent.click(screen.getByRole("button", { name: "Add" }));

beforeEach(() => save.mockReset());
afterEach(cleanup);

describe("the rules for services", () => {
    it("adds a place in one form, closes, and opens empty the next time", async () => {
        save.mockImplementation(async (rules) => ({ state: { rules, breaking: none } }));
        show();
        open();
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "https://GHCR.io/Acme/" } });
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        await waitFor(() => expect(screen.getByText("ghcr.io/acme")).toBeTruthy());
        expect(save).toHaveBeenCalledWith({ ...NO_RULES, registries: ["ghcr.io/acme"] });
        await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
        open();
        expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
    });

    it("says a place is not one before it is sent", () => {
        show();
        open();
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "not a place" } });
        expect(screen.getByText(/Write a registry/)).toBeTruthy();
        expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("puts a switch back when the change is refused", async () => {
        save.mockResolvedValue({ error: "No." });
        show();
        const toggle = screen.getByRole("switch", { name: /root/ });
        fireEvent.click(toggle);
        await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("No."));
        expect(toggle.getAttribute("aria-checked")).toBe("false");
    });

    it("names who would be refused next", () => {
        show(NO_RULES, {
            services: [{ id: "1", name: "web", project: "Shop", rule: "registry", subject: "nginx:1" }],
            more: true
        });
        expect(screen.getByText("Shop / web")).toBeTruthy();
        expect(screen.getByText("runs nginx:1")).toBeTruthy();
        expect(screen.getByText(/And more/)).toBeTruthy();
    });
});

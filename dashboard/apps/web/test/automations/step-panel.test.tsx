// @vitest-environment jsdom

/**
 * A step's side panel in the list view: Input and Output are what the last
 * test run saw at that step, Settings holds the step's own fields, and a step
 * a test failed on says so with the reason.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: vi.fn() }));
vi.mock("@/app/(app)/automations/alert-actions", () => ({}));
vi.mock("@/app/(app)/automations/actions", () => ({ rotateHookAction: vi.fn() }));

import { MessagesWrapper } from "../setup/i18n";
import {
    StepPanel,
    StepSelectionContext,
    type StepSelection
} from "@/app/(app)/automations/[id]/step-panel";
import type { PanelStep } from "@/app/(app)/automations/[id]/editor-state";

afterEach(cleanup);

const step = (extra: Partial<PanelStep>): PanelStep => ({
    nodeId: "n1",
    status: "succeeded",
    error: null,
    input: null,
    output: null,
    ...extra
});

function open(steps: Record<string, PanelStep>, nodeType = "core.http", selected = "n1") {
    const slot = document.createElement("div");
    document.body.appendChild(slot);
    const select = vi.fn();
    const value: StepSelection = { selected, select, slot, beside: true, steps, runId: "run-1" };
    render(
        <StepSelectionContext.Provider value={value}>
            <StepPanel
                nodeId="n1"
                nodeType={nodeType}
                title="Send a request"
                isTrigger={nodeType === "core.manual"}
                settings={<p>the step's fields</p>}
            />
        </StepSelectionContext.Provider>,
        { wrapper: MessagesWrapper }
    );
    return { slot, select };
}

describe("a step's panel", () => {
    it("opens on the settings and shows the step's own fields", () => {
        const { slot } = open({});
        expect(slot.textContent).toContain("the step's fields");
        expect(slot.textContent).toContain("Send a request");
    });

    it("shows what the last test gave the step as its input and its output", () => {
        const { slot } = open({
            n1: step({ input: { url: "https://example.com/a" }, output: { status: 201 } })
        });
        fireEvent.click(screen.getByRole("radio", { name: "Input" }));
        expect(slot.textContent).toContain("https://example.com/a");
        fireEvent.click(screen.getByRole("radio", { name: "Output" }));
        expect(slot.textContent).toContain("201");
        expect(screen.getByRole("link", { name: "Open the run" }).getAttribute("href")).toBe(
            "/automations/runs/run-1"
        );
    });

    it("shows only the settings before a test, and says a step was not reached", () => {
        open({});
        // Input and Output appear once a test run has something for the step
        expect(screen.queryByRole("radio", { name: "Output" })).toBeNull();
        expect(screen.queryByRole("radio", { name: "Input" })).toBeNull();
        cleanup();
        const reached = open({ n1: step({ output: null }) });
        fireEvent.click(screen.getByRole("radio", { name: "Input" }));
        expect(reached.slot.textContent).toContain("did not run in the last test");
    });

    it("marks a step the test failed on and names the reason", () => {
        const { slot } = open({ n1: step({ status: "failed", error: "unreachable" }) });
        expect(slot.textContent).toContain("Failed in test");
        fireEvent.click(screen.getByRole("radio", { name: "Output" }));
        expect(slot.textContent).toContain("It failed in the last test");
    });

    it("has no Input for a trigger, which starts the run", () => {
        open({ n1: step({ output: { started: true } }) }, "core.manual");
        expect(screen.queryByRole("radio", { name: "Input" })).toBeNull();
        expect(screen.getByRole("radio", { name: "Output" })).toBeTruthy();
    });

    it("draws nothing for a step that is not the open one", () => {
        const { slot } = open({}, "core.http", "other");
        expect(slot.textContent).toBe("");
    });

    it("closes from its button", () => {
        const { select } = open({});
        fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
        expect(select).toHaveBeenCalledWith(null);
    });
});

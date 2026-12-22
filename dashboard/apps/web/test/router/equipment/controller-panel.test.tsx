// @vitest-environment jsdom

/**
 * The UniFi controller card: on the setup page, it says why Polaris could not
 * finish the setup itself before it hands the operator the manual steps.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ControllerView } from "@/lib/router/equipment/controller-service";

vi.mock("@/app/(app)/router/reads", async () => ({
    ...(await import("@/app/(app)/router/equipment/actions"))
}));
vi.mock("@/app/(app)/router/equipment/actions", () => ({
    controllerViewAction: vi.fn(),
    startControllerAction: vi.fn(),
    stopControllerAction: vi.fn()
}));

const { ControllerPanel } = await import("@/app/(app)/router/equipment/controller-panel");

afterEach(() => cleanup());

const BASE: ControllerView = {
    phase: "setup",
    failure: null,
    startedAt: new Date().toISOString(),
    lanAddress: "192.168.88.10",
    port: 8443,
    username: "polaris",
    password: "secret-password",
    equipmentId: null,
    setupFailure: null,
    dialed: null,
    canRun: true
};

describe("ControllerPanel on the setup page", () => {
    it("carries the manual steps with no failure line when Polaris can still finish it", () => {
        render(<ControllerPanel view={BASE} onView={() => {}} />, { wrapper: MessagesWrapper });
        expect(screen.getByText(/Finish its first-run setup once/)).toBeTruthy();
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("shows no first-run steps once the controller has another administrator", () => {
        render(<ControllerPanel view={{ ...BASE, setupFailure: "signIn" }} onView={() => {}} />, {
            wrapper: MessagesWrapper
        });
        expect(screen.getByRole("alert").textContent).toBe(
            "Polaris could not sign in to the controller yet. It is setting up its own account there and tries again on its own."
        );
        // No first-run steps: the controller has an administrator already.
        expect(screen.queryByText(/Finish its first-run setup once/)).toBeNull();
    });

    it("names the address Polaris cannot reach and shows no first-run steps", () => {
        render(
            <ControllerPanel
                view={{ ...BASE, setupFailure: "unreachable", dialed: "192.168.88.10:8443" }}
                onView={() => {}}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getByRole("alert").textContent).toContain("192.168.88.10:8443");
        expect(screen.queryByText(/Finish its first-run setup once/)).toBeNull();
    });

    it("does not say it is still downloading once a started controller is unreachable", () => {
        render(
            <ControllerPanel
                view={{
                    ...BASE,
                    phase: "starting",
                    setupFailure: "unreachable",
                    dialed: "192.168.88.10:8443"
                }}
                onView={() => {}}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getByRole("alert").textContent).toContain("192.168.88.10:8443");
        expect(screen.getByRole("alert").textContent!.split("8443")).toHaveLength(2);
        expect(screen.queryByText(/Downloading and starting/)).toBeNull();
    });

    it("says the controller refused a step", () => {
        render(<ControllerPanel view={{ ...BASE, setupFailure: "refused" }} onView={() => {}} />, {
            wrapper: MessagesWrapper
        });
        expect(screen.getByRole("alert").textContent).toBe(
            "Polaris could not finish the controller's setup: it refused a step."
        );
    });

    it("says it tries again on its own for an unexpected failure", () => {
        render(
            <ControllerPanel view={{ ...BASE, setupFailure: "unexpected" }} onView={() => {}} />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getByRole("alert").textContent).toBe(
            "Polaris could not finish the controller's setup. It tries again on its own."
        );
    });
});

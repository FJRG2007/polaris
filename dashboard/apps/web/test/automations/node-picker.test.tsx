// @vitest-environment jsdom

/**
 * The canvas's node picker: groups named by where a node comes from, each item
 * with its words, and a preset picked hands back its value.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: vi.fn() }));
vi.mock("@/app/(app)/automations/alert-actions", () => ({}));
vi.mock("@/app/(app)/automations/actions", () => ({}));

import { MessagesWrapper } from "../setup/i18n";
import { Palette } from "@/app/(app)/automations/[id]/canvas-editor";
import { deliverApps, deliverManifests } from "../helpers/app-manifests";

// The nodes Places runs, and its name, come from its manifest, as the dashboard reads them.
beforeAll(() => deliverManifests(["places"]));
afterAll(() => deliverApps([]));

afterEach(cleanup);

function open(props: { stepsOnly?: boolean; triggersOnly?: boolean; apps?: string[] } = {}) {
    const onPick = vi.fn();
    render(
        <Palette
            open
            stepsOnly={props.stepsOnly ?? false}
            triggersOnly={props.triggersOnly}
            apps={props.apps ?? []}
            onOpenChange={vi.fn()}
            onPick={onPick}
        />,
        { wrapper: MessagesWrapper }
    );
    return onPick;
}

describe("the node picker", () => {
    it("groups triggers by where they come from", () => {
        open({ apps: ["home"] });
        for (const name of ["Basics", "Polaris", "Automations", "Places", "Logic", "Send"])
            expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    });

    it("finds a Polaris event by its words and hands back the preset", () => {
        const onPick = open();
        fireEvent.change(screen.getByPlaceholderText("Search nodes"), {
            target: { value: "When the NAS goes offline" }
        });
        fireEvent.click(screen.getByText("When the NAS goes offline"));
        expect(onPick).toHaveBeenCalledWith("core.onEvent#nasOffline");
    });

    it("finds a node by a word of the other language, named as the outcome", () => {
        const onPick = open({ apps: ["mail"] });
        fireEvent.change(screen.getByPlaceholderText("Search nodes"), {
            target: { value: "correo llega" }
        });
        fireEvent.click(screen.getByText("When an email arrives"));
        expect(onPick).toHaveBeenCalledWith("core.onEvent#mailReceived");
    });

    it("offers no step groups where only a trigger fits", () => {
        open({ triggersOnly: true });
        expect(screen.getAllByText("Basics").length).toBeGreaterThan(0);
        expect(screen.queryByText("Logic")).toBeNull();
    });

    it("offers no trigger groups where only a step fits", () => {
        open({ stepsOnly: true });
        expect(screen.queryByText("Basics")).toBeNull();
        expect(screen.getAllByText("Logic").length).toBeGreaterThan(0);
    });
});

// @vitest-environment jsdom

/** The list draws steps started together side by side, and keeps them so on edit. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: vi.fn() }));
vi.mock("@/app/(app)/automations/alert-actions", () => ({}));
vi.mock("@/app/(app)/automations/actions", () => ({}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() })
}));

import { useState } from "react";
import * as core from "@polaris/core";
import { MessagesWrapper } from "../setup/i18n";
import type { AutomationDetail } from "@/lib/automations/service";
import { NodeList, SharedRows } from "@/app/(app)/automations/[id]/automation-editor";
import { StepSelectionContext } from "@/app/(app)/automations/[id]/step-panel";

afterEach(cleanup);

const DETAIL = { appNodes: {}, eventApps: [] } as unknown as AutomationDetail;
const wait = (id: string) => ({
    node: {
        id,
        type: "core.delay",
        typeVersion: 1,
        config: { for: { amount: 1, unit: "minutes" } }
    }
});

describe("steps started together", () => {
    it("are one card each, and removing the first keeps the others together", () => {
        const onChange = vi.fn<(steps: core.ListStep[]) => void>();
        render(
            <NodeList
                nodes={core.parallelList([wait("a"), wait("b"), wait("c")])}
                onChange={onChange}
                only="steps"
                addLabel="Add step"
                detail={DETAIL}
                secrets={[]}
                readOnly={false}
                onChanged={() => undefined}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getByText("These run at the same time.")).toBeTruthy();
        const removes = screen.getAllByRole("button", { name: "Remove" });
        expect(removes).toHaveLength(3);
        fireEvent.click(removes[0]!);
        const next = onChange.mock.calls[0]![0];
        expect(core.parallelRows(next).map((row) => row.node.id)).toEqual(["b", "c"]);
    });
});

describe("a step under two Whens", () => {
    function Blocks() {
        const [selected, select] = useState<string | null>(null);
        const [openedIn, onOpenedIn] = useState<{ id: string; at: number } | null>(null);
        return (
            <StepSelectionContext.Provider
                value={{ selected, select, beside: false, slot: null, steps: {}, runId: null }}
            >
                {[0, 1].map((at) => (
                    <SharedRows
                        key={at}
                        shared={new Map([["a", 0]])}
                        at={at}
                        openedIn={openedIn}
                        onOpenedIn={onOpenedIn}
                    >
                        <NodeList
                            nodes={[wait("a")]}
                            onChange={() => undefined}
                            only="steps"
                            addLabel="Add step"
                            detail={DETAIL}
                            secrets={[]}
                            readOnly={false}
                            onChanged={() => undefined}
                        />
                    </SharedRows>
                ))}
            </StepSelectionContext.Provider>
        );
    }

    it("says so, and opens its settings only where it was opened from", () => {
        render(<Blocks />, { wrapper: MessagesWrapper });
        expect(screen.getAllByText("Also under another When")).toHaveLength(2);
        fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]!);
        // One node, one panel; the dialog it opens hides the cards behind it.
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
        const card = (name: string) => screen.getAllByRole("button", { name, hidden: true });
        expect(card("Done")).toHaveLength(1);
        expect(card("Edit")).toHaveLength(1);
    });
});

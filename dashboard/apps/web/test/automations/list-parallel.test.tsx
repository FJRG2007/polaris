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

import * as core from "@polaris/core";
import { MessagesWrapper } from "../setup/i18n";
import type { AutomationDetail } from "@/lib/automations/service";
import { NodeList } from "@/app/(app)/automations/[id]/automation-editor";

afterEach(cleanup);

const DETAIL = { appNodes: {}, eventApps: [] } as unknown as AutomationDetail;
const wait = (id: string) => ({
    node: { id, type: "core.delay", typeVersion: 1, config: { for: { amount: 1, unit: "minutes" } } }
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

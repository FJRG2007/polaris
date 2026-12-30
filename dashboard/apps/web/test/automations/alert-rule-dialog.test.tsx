// @vitest-environment jsdom

/**
 * "New alert": it starts empty, refuses to create until it says what to watch,
 * and then makes the alert it was told. An up-or-down reading asks for no value.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
const createAlertAction = vi.fn();

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() })
}));
vi.mock("@/app/(app)/automations/actions", () => ({
    createAlertAction: (...args: unknown[]) => createAlertAction(...args),
    thresholdSubjectsAction: async () => ({
        items: [{ id: "0192f6a0-0000-7000-8000-0000000000aa", name: "web-1" }],
        next: null
    })
}));
vi.mock("@/app/(app)/automations/automations-polls", () => ({
    thresholdChoices: async () => ({
        ok: true,
        kinds: [{ kind: "host", sources: [{ id: "host.cpu", unit: "%" }] }]
    })
}));
vi.mock("@/components/automations/notice-delivery-fields", () => ({
    NoticeDeliveryFields: () => null
}));
// The picker's own paging has its own tests; here it is one choice.
vi.mock("@/components/paged-picker", () => ({
    PagedPicker: ({ onValueChange }: { onValueChange: (id: string) => void }) => (
        <button type="button" onClick={() => onValueChange("0192f6a0-0000-7000-8000-0000000000aa")}>
            pick web-1
        </button>
    )
}));
vi.mock("@polaris/ui", async (original) => ({
    ...(await original<Record<string, unknown>>()),
    Select: (props: {
        value: string;
        options: { value: string; label: string }[];
        onValueChange: (value: string) => void;
        "aria-label": string;
    }) => (
        <select
            aria-label={props["aria-label"]}
            value={props.value}
            onChange={(event) => props.onValueChange(event.target.value)}
        >
            <option value="" />
            {props.options.map((option) => (
                <option key={option.value} value={option.value}>
                    {option.label}
                </option>
            ))}
        </select>
    )
}));

import { MessagesWrapper } from "../setup/i18n";
import { AlertRuleDialog } from "../../src/app/(app)/automations/alert-rule-dialog";

beforeEach(() => {
    push.mockReset();
    createAlertAction.mockReset().mockResolvedValue({ ok: true, id: "new-id" });
});
afterEach(cleanup);

describe("the new alert dialog", () => {
    it("creates the alert once it has a name, something to watch and a value", async () => {
        render(<AlertRuleDialog orgId={null} onClose={vi.fn()} onBack={vi.fn()} />, {
            wrapper: MessagesWrapper
        });
        const create = screen.getByRole("button", { name: "Create alert" });
        expect(create.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(create);
        expect(createAlertAction).not.toHaveBeenCalled();

        fireEvent.change(screen.getByLabelText("Name *"), { target: { value: "Server hot" } });
        await screen.findByText("Server");
        fireEvent.change(screen.getByLabelText("Watch"), { target: { value: "host" } });
        fireEvent.click(screen.getByText("pick web-1"));
        fireEvent.change(screen.getByLabelText(/^Value/), { target: { value: "90" } });
        expect(create.getAttribute("aria-disabled")).toBe("false");
        fireEvent.click(create);

        await waitFor(() => expect(push).toHaveBeenCalledWith("/automations/new-id"));
        expect(createAlertAction.mock.calls[0]?.[0]).toMatchObject({
            name: "Server hot",
            source: "host.cpu",
            comparator: "gt",
            value: 90,
            minutes: 5,
            severity: "warning",
            tellRecovery: true,
            orgId: null
        });
    });
});

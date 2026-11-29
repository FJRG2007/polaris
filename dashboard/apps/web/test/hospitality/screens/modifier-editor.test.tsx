// @vitest-environment jsdom

/** The product dialog's sizes and extras, edited the way a manager would. */

import { useMemo, useState } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({ useHospitalityT: () => (key: string) => key }));

const { ModifierEditor } = await import("@polaris-app/hospitality/src/screens/modifier-editor");
const { checkDrafts, toGroups } = await import("@polaris-app/hospitality/src/model/modifier-draft");
type Drafts = Parameters<typeof ModifierEditor>[0]["value"];

let saved: unknown = null;
function Editor() {
    const [groups, setGroups] = useState<Drafts>([]);
    const check = useMemo(() => checkDrafts(groups), [groups]);
    saved = check.ok ? toGroups(groups) : null;
    return <ModifierEditor value={groups} check={check} onChange={(next) => setGroups(next)} />;
}

afterEach(cleanup);

describe("ModifierEditor", () => {
    it("adds sizes as one required choice, and extras up to a limit the manager sets", async () => {
        const user = userEvent.setup();
        render(<Editor />);
        expect(screen.getByText("modifiers.empty")).toBeTruthy();
        await user.click(screen.getByRole("button", { name: /modifiers.addSizes/ }));
        await user.type(screen.getAllByLabelText("modifiers.optionPrice")[2]!, "1,50");
        expect(saved).toEqual([
            expect.objectContaining({
                name: "modifiers.sizes.name",
                min: 1,
                max: 1,
                options: [expect.objectContaining({ price: 0 }), expect.objectContaining({ price: 0 }), expect.objectContaining({ price: 150 })]
            })
        ]);

        await user.click(screen.getByRole("button", { name: /modifiers.addExtras/ }));
        // A new extra has no name yet: nothing saves until it does.
        expect(saved).toBeNull();
        await user.type(screen.getAllByLabelText("modifiers.optionName")[3]!, "Queso");
        await user.click(screen.getAllByRole("button", { name: /modifiers.addOption/ })[1]!);
        await user.type(screen.getAllByLabelText("modifiers.optionName")[4]!, "queso");
        expect(screen.getByText("modifiers.problems.repeated")).toBeTruthy();
        await user.clear(screen.getAllByLabelText("modifiers.optionName")[4]!);
        await user.type(screen.getAllByLabelText("modifiers.optionName")[4]!, "Bacon");
        // Up to 3 by default, held at the number of options.
        expect(screen.getAllByRole("button", { name: "modifiers.more" })[1]!.hasAttribute("disabled")).toBe(true);
        await user.click(screen.getAllByRole("button", { name: "modifiers.fewer" })[1]!);
        expect((saved as Array<{ min: number; max: number }>)[1]).toMatchObject({ min: 0, max: 1 });
    });

    it("removes a group", async () => {
        const user = userEvent.setup();
        render(<Editor />);
        await user.click(screen.getByRole("button", { name: /modifiers.addExtras/ }));
        await user.click(screen.getByRole("button", { name: "modifiers.removeGroup" }));
        expect(screen.getByText("modifiers.empty")).toBeTruthy();
    });
});

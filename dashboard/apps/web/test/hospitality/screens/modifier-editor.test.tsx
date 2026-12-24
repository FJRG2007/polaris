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

    it("starts cooking point, sides, without and a custom group as normal groups the manager can edit", async () => {
        const user = userEvent.setup();
        render(<Editor />);
        await user.click(screen.getByRole("button", { name: /modifiers.addCooking/ }));
        await user.click(screen.getByRole("button", { name: /modifiers.addSides/ }));
        await user.click(screen.getByRole("button", { name: /modifiers.addWithout/ }));
        const groups = saved as Array<{ name: string; min: number; max: number; options: Array<{ name: string; remove?: boolean }> }>;
        expect(groups.map((g) => [g.name, g.min, g.max, g.options.length])).toEqual([
            ["modifiers.cooking.name", 1, 1, 4],
            ["modifiers.sides.name", 1, 1, 4],
            ["modifiers.without.name", 0, 4, 4]
        ]);
        expect(groups[2]!.options.every((o) => o.remove === true)).toBe(true);
        // A template is only a start: its options rename like any other.
        await user.clear(screen.getAllByLabelText("modifiers.optionName")[4]!);
        await user.type(screen.getAllByLabelText("modifiers.optionName")[4]!, "Patatas gajo");
        expect((saved as typeof groups)[1]!.options[0]!.name).toBe("Patatas gajo");

        // The custom group starts with one unnamed option, so it does not save until it has a name.
        await user.click(screen.getByRole("button", { name: /modifiers.addCustom/ }));
        expect(saved).toBeNull();
        const names = screen.getAllByLabelText("modifiers.optionName");
        await user.type(names[names.length - 1]!, "Pan sin gluten");
        expect((saved as typeof groups)[3]).toMatchObject({ name: "modifiers.custom", min: 0, max: 1, options: [{ name: "Pan sin gluten" }] });
    });

    it("marks an option as Other, typed by the waiter, and never as a removal at once", async () => {
        const user = userEvent.setup();
        render(<Editor />);
        await user.click(screen.getByRole("button", { name: /modifiers.addCustom/ }));
        await user.type(screen.getByLabelText("modifiers.optionName"), "Otro");
        await user.click(screen.getByRole("button", { name: "extras.more" }));
        await user.click(screen.getByRole("checkbox", { name: "extras.other" }));
        expect((saved as Array<{ options: Array<{ other?: boolean }> }>)[0]!.options[0]).toMatchObject({ other: true });
        // A removal is a fixed word: choosing it hides Other and drops it from what is saved.
        await user.click(screen.getByRole("checkbox", { name: "extras.remove" }));
        expect(screen.queryByRole("checkbox", { name: "extras.other" })).toBeNull();
        const option = (saved as Array<{ options: Array<{ other?: boolean; remove?: boolean }> }>)[0]!.options[0]!;
        expect(option.remove).toBe(true);
        expect(option.other).toBeUndefined();
    });
});

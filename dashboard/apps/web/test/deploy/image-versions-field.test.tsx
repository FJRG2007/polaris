// @vitest-environment jsdom

/** The versions a service follows: checked as it is typed, and answered with the
 *  newest one there is, so a pattern that matches nothing is seen at once. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ImageVersionsField } from "@/app/(app)/apps/deploy/image-versions-field";

const save = vi.fn();
vi.mock("@/app/(app)/apps/deploy/deploy-behaviour-actions", () => ({
    setImageVersionsAction: (id: string, value: string) => save(id, value)
}));

afterEach(() => {
    cleanup();
    save.mockReset();
});

function draw(saved: string | null = null) {
    const onSaved = vi.fn();
    render(
        <ImageVersionsField applicationId="app-1" tag="17.2" saved={saved} disabled={false} onSaved={onSaved} />,
        { wrapper: MessagesWrapper }
    );
    const field = screen.getByLabelText<HTMLInputElement>("Versions to follow");
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
    return { onSaved, field, button, type: (value: string) => fireEvent.change(field, { target: { value } }) };
}

describe("the versions a service follows", () => {
    it("says what runs now, and saves nothing unchanged", () => {
        const { field, button, type } = draw("17.*");
        expect(field.placeholder).toBe("Only 17.2");
        expect(button.disabled).toBe(true);
        type(" 17.* ");
        expect(button.disabled).toBe(true);
    });

    it("refuses what can never be a tag while it is typed", () => {
        const { button, type } = draw();
        type("17:*");
        expect(screen.getByText(/Enter the versions to follow/)).toBeDefined();
        expect(button.disabled).toBe(true);
    });

    it("answers with the newest version there is", async () => {
        save.mockResolvedValue({ newest: "17.4", readable: true });
        const { button, onSaved, type } = draw();
        type("17.*");
        fireEvent.click(button);
        expect(await screen.findByText("Saved. The newest one now is 17.4.")).toBeDefined();
        expect(save).toHaveBeenCalledExactlyOnceWith("app-1", "17.*");
        expect(onSaved).toHaveBeenCalledWith("17.*");
    });

    it("says when nothing matches, and when the registry would not answer", async () => {
        save.mockResolvedValueOnce({ newest: null, readable: true });
        const { button, type } = draw();
        type("99.*");
        fireEvent.click(button);
        expect(await screen.findByText(/has no such version yet/)).toBeDefined();
        save.mockResolvedValueOnce({ newest: null, readable: false });
        type("98.*");
        fireEvent.click(button);
        expect(await screen.findByText(/did not list the versions/)).toBeDefined();
    });

    it("goes back to its own tag when emptied, and keeps the old choice if that fails", async () => {
        save.mockResolvedValueOnce({ error: "No" }).mockResolvedValueOnce({ newest: null, readable: true });
        const { button, onSaved, type } = draw("17.*");
        type("");
        fireEvent.click(button);
        expect(await screen.findByText("No")).toBeDefined();
        expect(onSaved).not.toHaveBeenCalled();
        fireEvent.click(button);
        await vi.waitFor(() => expect(onSaved).toHaveBeenCalledWith(null));
    });
});

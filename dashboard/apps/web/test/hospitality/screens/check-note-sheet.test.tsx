// @vitest-environment jsdom
/**
 * The note on the whole check, rendered: written, aimed at a station, saved
 * trimmed; emptied or removed, it goes back to everyone.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({ useHospitalityT: () => (key: string) => key }));

const { CheckNoteSheet } = await import("@polaris-app/hospitality/src/screens/check-note-sheet");

afterEach(cleanup);

describe("hospitality check note sheet", () => {
    it("saves the typed note, trimmed, for the station chosen", () => {
        const onSave = vi.fn();
        render(<CheckNoteSheet initial={{ note: "", target: "all" }} onClose={() => undefined} onSave={onSave} />);
        expect(screen.queryByText("checkNote.clear")).toBeNull();
        fireEvent.change(screen.getByLabelText("checkNote.label"), { target: { value: "  Mains together  " } });
        const bar = screen.getByRole("radio", { name: "checkNote.targets.bar" });
        fireEvent.click(bar);
        expect(bar.getAttribute("aria-checked")).toBe("true");
        fireEvent.click(screen.getByText("checkNote.done"));
        expect(onSave).toHaveBeenCalledWith({ note: "Mains together", target: "bar" });
    });

    it("takes a note off, and an emptied note goes back to everyone", () => {
        const onSave = vi.fn();
        render(<CheckNoteSheet initial={{ note: "Birthday", target: "kitchen" }} onClose={() => undefined} onSave={onSave} />);
        expect((screen.getByLabelText("checkNote.label") as HTMLTextAreaElement).maxLength).toBe(200);
        fireEvent.click(screen.getByText("checkNote.clear"));
        expect(onSave).toHaveBeenLastCalledWith({ note: "", target: "all" });
        fireEvent.change(screen.getByLabelText("checkNote.label"), { target: { value: "   " } });
        fireEvent.click(screen.getByText("checkNote.done"));
        expect(onSave).toHaveBeenLastCalledWith({ note: "", target: "all" });
    });
});

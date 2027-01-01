// @vitest-environment jsdom
/** The list of addresses an environment may connect to, and the dialog one is added in. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { OutgoingList } from "@/app/(app)/apps/deploy/settings/outgoing-list";

vi.mock("@/components/i18n/i18n-provider", () => ({ useTranslations: () => (key: string) => key }));

afterEach(cleanup);

function open(hosts: string[]) {
    const onChange = vi.fn();
    render(<OutgoingList hosts={hosts} disabled={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "networking.outgoing.add" }));
    const field = screen.getByLabelText("networking.outgoing.addTitle", { selector: "input" });
    const type = (value: string) => fireEvent.change(field, { target: { value } });
    const submit = () => fireEvent.submit(field.closest("form")!);
    return { onChange, field, type, submit };
}

describe("the addresses a limited environment connects to", () => {
    it("adds one in the form it is kept, in order", () => {
        const { onChange, type, submit } = open(["b.example.com"]);
        type("https://A.example.com/path");
        submit();
        expect(onChange).toHaveBeenCalledWith(["a.example.com", "b.example.com"]);
    });

    it("takes neither a wrong one nor one already there", () => {
        const { onChange, field, type, submit } = open(["a.example.com"]);
        for (const value of ["*", "a.example.com"]) {
            type(value);
            expect(field.getAttribute("aria-invalid")).toBe("true");
            submit();
        }
        expect(onChange).not.toHaveBeenCalled();
    });
});

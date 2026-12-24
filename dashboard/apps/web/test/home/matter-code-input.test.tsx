// @vitest-environment jsdom

/** A long Matter code stays in one field while it is being edited down. */

import { useState } from "react";
import "@/components/app-host/client";
import { withMessages } from "../setup/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MatterCodeInput } from "@polaris-app/places/src/screens/matter-code-input";

function Field({ initial }: { initial: string }) {
    const [value, setValue] = useState(initial);
    return <MatterCodeInput value={value} onValueChange={setValue} label="Code" />;
}

afterEach(cleanup);

describe("a scanned code", () => {
    it("keeps its field when cleared, until the short form is asked for", () => {
        render(withMessages(<Field initial="MT:Y.K9042C00KA0648G00" />));
        const field = screen.getByRole("textbox", { name: "Code" });
        fireEvent.change(field, { target: { value: "" } });
        expect(screen.getByRole("textbox", { name: "Code" })).toBe(field);
        expect(field.isConnected).toBe(true);
        fireEvent.click(screen.getByRole("button"));
        expect(field.isConnected).toBe(false);
    });
});

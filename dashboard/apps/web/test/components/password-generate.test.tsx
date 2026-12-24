// @vitest-environment jsdom

/**
 * The Generate button on a password field: it fills a password made for the
 * field's context, shows it, announces it, fills a repeat twin too, and is not
 * there at all on a field that did not ask for it (an existing secret).
 */

import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { Input } from "@polaris/ui";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

afterEach(cleanup);

function Pair() {
    const [first, setFirst] = useState("");
    const [again, setAgain] = useState("");
    return (
        <form>
            <Input
                type="password"
                aria-label="password"
                generate="wifi"
                value={first}
                onChange={(event) => setFirst(event.target.value)}
                onGenerate={(made) => {
                    setFirst(made);
                    setAgain(made);
                }}
            />
            <Input
                type="password"
                aria-label="again"
                value={again}
                onChange={(event) => setAgain(event.target.value)}
            />
        </form>
    );
}

describe("a password field that can generate", () => {
    it("fills a password for its policy and reveals it", async () => {
        const user = userEvent.setup();
        function One() {
            const [value, setValue] = useState("");
            return (
                <Input
                    type="password"
                    aria-label="wifi"
                    generate="wifi"
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                />
            );
        }
        render(<One />);
        const field = screen.getByLabelText("wifi") as HTMLInputElement;
        expect(field.type).toBe("password");
        await user.click(screen.getByRole("button", { name: "Generate password" }));
        expect(field.value).toMatch(/^[A-Za-z0-9]{20}$/);
        expect(field.type).toBe("text");
        const status = screen.getByRole("status");
        await waitFor(() => expect(status.textContent).toBe("Password generated and shown"));
        await user.click(screen.getByRole("button", { name: "Generate password" }));
        expect(status.textContent).toBe("");
        await waitFor(() => expect(status.textContent).toBe("Password generated and shown"));
    });

    it("fills both fields when it has a repeat twin", async () => {
        const user = userEvent.setup();
        render(<Pair />);
        await user.click(screen.getByRole("button", { name: "Generate password" }));
        const first = screen.getByLabelText("password") as HTMLInputElement;
        const again = screen.getByLabelText("again") as HTMLInputElement;
        expect(first.value).not.toBe("");
        expect(again.value).toBe(first.value);
    });

    it("fills a named twin in an uncontrolled form", async () => {
        const user = userEvent.setup();
        render(
            <form>
                <Input
                    name="next"
                    type="password"
                    aria-label="next"
                    generate="account"
                    twinName="repeat"
                />
                <Input name="repeat" type="password" aria-label="repeat" />
            </form>
        );
        await user.click(screen.getByRole("button", { name: "Generate password" }));
        const next = screen.getByLabelText("next") as HTMLInputElement;
        expect(next.value.length).toBeGreaterThanOrEqual(10);
        expect((screen.getByLabelText("repeat") as HTMLInputElement).value).toBe(next.value);
    });

    it("offers no button on a field that did not ask, or that is not a password", () => {
        render(
            <>
                <Input type="password" aria-label="existing" />
                <Input type="text" aria-label="plain" generate="wifi" />
                <Input type="password" aria-label="locked" generate="wifi" disabled />
            </>
        );
        expect(screen.queryByRole("button", { name: "Generate password" })).toBeNull();
    });
});

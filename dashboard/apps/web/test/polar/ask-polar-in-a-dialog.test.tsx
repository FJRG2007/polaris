// @vitest-environment jsdom

/**
 * Ask Polar, pressed inside a window over the page.
 *
 * The panel opens on the page, behind the window and out of reach of it, so pressing
 * the button on a failed deploy looked like it did nothing. The window closes, and the
 * one it was opened from with it.
 */

import { useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@polaris/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const ask = vi.fn();
vi.mock("@/components/polar/polar-state", () => ({ usePolarOptional: () => ({ allowed: true, ask }) }));

const { AskPolarButton } = await import("@/components/polar/ask-polar-button");

const button = <AskPolarButton label="Ask Polar" send quote={() => "exit code 143"} question="Why?" />;

function Windows({ keep = false }: { keep?: boolean }) {
    const [outer, setOuter] = useState(true);
    const [inner, setInner] = useState(true);
    return (
        <Dialog open={outer} onOpenChange={(open) => !keep && setOuter(open)}>
            <DialogContent aria-describedby={undefined}>
                <DialogTitle>Service</DialogTitle>
                <Dialog open={inner} onOpenChange={setInner}>
                    <DialogContent aria-describedby={undefined} showClose={false}>
                        <DialogTitle>Log</DialogTitle>
                        {button}
                    </DialogContent>
                </Dialog>
            </DialogContent>
        </Dialog>
    );
}

beforeEach(() => ask.mockClear());
afterEach(cleanup);

describe("Ask Polar inside a window", () => {
    it("asks, and closes every window over the panel", () => {
        render(<Windows />);
        fireEvent.click(screen.getByRole("button", { name: "Ask Polar" }));
        expect(ask).toHaveBeenCalledWith("exit code 143", "Why?", true);
        expect(screen.queryByText("Log")).toBeNull();
        expect(screen.queryByText("Service")).toBeNull();
    });

    it("leaves open a window that refuses to close, as its own close button does", () => {
        render(<Windows keep />);
        fireEvent.click(screen.getByRole("button", { name: "Ask Polar" }));
        expect(screen.queryByText("Log")).toBeNull();
        expect(screen.queryByText("Service")).not.toBeNull();
    });

    it("only asks when there is no window", () => {
        render(button);
        fireEvent.click(screen.getByRole("button", { name: "Ask Polar" }));
        expect(ask).toHaveBeenCalledTimes(1);
    });
});

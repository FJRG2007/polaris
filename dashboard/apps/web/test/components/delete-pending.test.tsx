// @vitest-environment jsdom

/**
 * A delete that waits for the server says so where the reader pressed it: the
 * confirm button reads "Deleting..." until the answer, and only then does the
 * dialog go.
 */

import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDeleteDialog } from "@polaris/ui";
import { useConfirm } from "@/components/confirm-dialog";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => (key: string) =>
        key === "optimistic.deleting" ? "Deleting..." : key
}));

afterEach(cleanup);

function Harness({ run, done }: { run: () => Promise<void>; done: () => void }) {
    const [confirm, element] = useConfirm();
    return (
        <>
            <button
                type="button"
                onClick={() =>
                    void confirm({ title: "Remove it?", confirmLabel: "Remove", run }).then(done)
                }
            >
                open
            </button>
            {element}
        </>
    );
}

describe("a delete waiting for the server", () => {
    it("keeps the confirmation open, reading Deleting..., until the work settles", async () => {
        const user = userEvent.setup();
        let answer = () => {};
        const done = vi.fn();
        render(<Harness run={() => new Promise<void>((r) => (answer = r))} done={done} />);

        await user.click(screen.getByText("open"));
        await user.click(screen.getByRole("button", { name: "Remove" }));

        const button = screen.getByRole("button", { name: "Deleting..." });
        expect(button).toHaveProperty("disabled", true);
        await user.keyboard("{Escape}");
        expect(screen.getByText("Remove it?")).toBeTruthy();
        expect(done).not.toHaveBeenCalled();

        answer();
        await waitFor(() => expect(screen.queryByText("Remove it?")).toBeNull());
        expect(done).toHaveBeenCalled();
    });

    it("reads Deleting... on a typed confirmation while pending", () => {
        render(
            <ConfirmDeleteDialog
                open
                pending
                requireTyping={false}
                name="prod"
                kind="project"
                onOpenChange={() => {}}
                onConfirm={() => {}}
            />
        );
        expect(screen.getByRole("button", { name: "Deleting..." })).toHaveProperty(
            "disabled",
            true
        );
    });
});

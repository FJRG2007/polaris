// @vitest-environment jsdom
/**
 * A comment left on several lines of a session's diff: picked by the numbers
 * beside them, written once, and held with the others until it is sent.
 */

import { withMessages } from "../setup/i18n";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DiffReview } from "@/components/agents/sessions/diff-review";

afterEach(cleanup);

const DIFF = ["@@ -1,2 +1,3 @@", " one", "+two", "+three"].join("\n");

it("holds one comment for the lines picked", () => {
    const added = vi.fn();
    render(
        withMessages(
            <DiffReview
                path="a.ts"
                text={DIFF}
                comments={[]}
                onAdd={added}
                onRemove={() => undefined}
                onSendSelection={async () => true}
            />
        )
    );
    fireEvent.click(screen.getByRole("button", { name: "Select line 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Select line 3" }), { shiftKey: true });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Merge these" } });
    fireEvent.click(screen.getByRole("button", { name: "Add comment" }));
    expect(added).toHaveBeenCalledWith({
        path: "a.ts",
        side: "new",
        line: 3,
        start: 1,
        code: " one\n+two\n+three",
        body: "Merge these"
    });
    expect(screen.queryByRole("textbox")).toBeNull();
});

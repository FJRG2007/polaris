// @vitest-environment jsdom
/** Saving a file leaves the editor as it was: never an instant of the old text,
 *  which would take the cursor and the selection with it. */

import { ToastProvider } from "@polaris/ui";
import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FileEditor } from "@/components/polar/workbench/file-editor";

const drawn: string[] = [];

vi.unmock("@/components/agents/sessions/sessions-polls");
vi.mock("@/components/code-editor", () => ({
    default: (props: { value: string; onChange: (text: string) => void; onSave: () => void }) => {
        drawn.push(props.value);
        return (
            <>
                <textarea
                    aria-label="text"
                    value={props.value}
                    onChange={(event) => props.onChange(event.target.value)}
                />
                <button type="button" onClick={props.onSave}>
                    save it
                </button>
            </>
        );
    }
}));

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it("never draws the old text while a save lands", async () => {
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
            url.includes("sessions/file")
                ? Response.json({ value: { answer: { kind: "text", path: "a.txt", text: "old", version: "v1" } } })
                : Response.json({ value: { ok: true, version: "v2" } })
        )
    );
    render(
        <ToastProvider>
            <MessagesWrapper>
                <FileEditor sessionId="s1" path="a.txt" live stamp="" />
            </MessagesWrapper>
        </ToastProvider>
    );
    const box = await screen.findByRole("textbox", { name: "text" });
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe("old"));
    fireEvent.change(box, { target: { value: "new" } });
    drawn.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "save it" }));
    await waitFor(() => expect(screen.queryByText("Saving...")).toBeNull());
    expect(new Set(drawn)).toEqual(new Set(["new"]));
});

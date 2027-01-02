// @vitest-environment jsdom
/** A session's files on a phone: browse, search, new, rename and delete. */

import { ToastProvider } from "@polaris/ui";
import { MessagesWrapper } from "../../setup/i18n";
import { PhoneFiles } from "@/components/polar/phone/files";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.unmock("@/components/agents/sessions/sessions-polls");
vi.mock("@/components/polar/workbench/file-editor", () => ({
    FileEditor: ({ path }: { path: string }) => <p>editing {path}</p>,
    saveDraft: vi.fn()
}));

const answer = (value: unknown) => new Response(JSON.stringify({ value }));
let sent: { op: string; input: any }[] = [];

beforeEach(() => {
    sent = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: { body?: string }) => {
            if (url.includes("sessions/files"))
                return answer({
                    answer: { kind: "files", truncated: false, paths: ["README.md", "src/app/main.ts", "src/x.ts"] }
                });
            const input = JSON.parse(init!.body!).input;
            sent.push({ op: url.split("/").at(-1)!, input });
            if (url.endsWith("search"))
                return answer({ ok: true, cut: false, files: [{ path: "src/x.ts", lines: [{ line: 3, before: "", match: "total", after: "" }] }] });
            return answer({ ok: true, version: "v2" });
        })
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const draw = () =>
    render(<PhoneFiles sessionId="s1" live stamp="" />, {
        wrapper: ({ children }) => (
            <ToastProvider>
                <MessagesWrapper>{children}</MessagesWrapper>
            </ToastProvider>
        )
    });
const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("button", { name }));

describe("the phone's files screen", () => {
    it("goes into folders and opens a file", async () => {
        draw();
        await press("src");
        await press("app");
        await press("main.ts");
        expect(screen.getByText("editing src/app/main.ts")).toBeTruthy();
    });

    it("makes a file in the folder on screen and renames it", async () => {
        draw();
        await press("src");
        await press("New");
        await press("Create file");
        fireEvent.change(screen.getByRole("textbox", { name: "Create file" }), { target: { value: "y.ts" } });
        await press("Save name");
        await waitFor(() => expect(screen.getByText("editing src/y.ts")).toBeTruthy());
        expect(sent.at(-1)).toMatchObject({ op: "write", input: { path: "src/y.ts", version: "-" } });
        await press("Files");
        await press("Actions for x.ts");
        await press("Rename");
        fireEvent.change(screen.getByRole("textbox", { name: "Rename" }), { target: { value: "z.ts" } });
        await press("Save name");
        await waitFor(() =>
            expect(sent.at(-1)).toEqual({ op: "move", input: { from: "src/x.ts", to: "src/z.ts", copy: false } })
        );
    });

    it("deletes only once it is confirmed", async () => {
        draw();
        await press("Actions for README.md");
        await press("Delete");
        expect(sent).toEqual([]);
        const dialog = await screen.findByRole("dialog");
        fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
        await waitFor(() => expect(sent).toEqual([{ op: "delete", input: { paths: ["README.md"] } }]));
    });

    it("searches inside the files", async () => {
        draw();
        await screen.findByRole("button", { name: "README.md" });
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "total" } });
        fireEvent.click(screen.getByRole("checkbox"));
        expect(await screen.findByText("3: total", {}, { timeout: 3000 })).toBeTruthy();
    });
});

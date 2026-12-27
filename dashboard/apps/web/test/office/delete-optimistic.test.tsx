// @vitest-environment jsdom

/** Destroying a document takes its row at once, and a refusal puts it back. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ToastProvider } from "@polaris/ui";
import { OfficeView } from "@/app/(app)/office/office-view";

const answers: ((value: { error?: string }) => void)[] = [];
const row = (id: string, title: string) => ({
    id,
    kind: "doc" as const,
    title,
    excerpt: "",
    orgId: null,
    orgName: null,
    archived: false,
    trashed: true,
    editedBy: "",
    editedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    openedAt: null,
    starred: false,
    shared: false
});

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() })
}));
vi.mock("@/components/shelf-scope", () => ({ useShelfScope: () => "personal" }));
vi.mock("@/app/(app)/office/google-import-dialog", () => ({ GoogleImportDialog: () => null }));
vi.mock("@/components/file-picker/file-picker-dialog", () => ({ FilePickerDialog: () => null }));
vi.mock("@/components/file-picker/as-files", () => ({ asFiles: vi.fn() }));
vi.mock("@/app/(app)/office/document-preview", () => ({ DocumentPreview: () => null }));
vi.mock("@/app/(app)/office/actions", () => ({
    listDocumentsAction: async () => ({
        documents: [row("one", "First draft"), row("two", "Second draft")]
    }),
    createDocumentAction: vi.fn(),
    starDocumentAction: vi.fn(),
    archiveDocumentAction: vi.fn(),
    trashDocumentAction: vi.fn(),
    deleteDocumentAction: () => new Promise((resolve) => answers.push(resolve))
}));

afterEach(cleanup);

describe("deleting a document for good", () => {
    it("drops the row before the answer and restores it, in place, on a refusal", async () => {
        render(
            <ToastProvider>
                <OfficeView
                    shelf="trashed"
                    kind=""
                    starredOnly={false}
                    sharedOnly={false}
                    title="Bin"
                    description=""
                />
            </ToastProvider>,
            { wrapper: MessagesWrapper }
        );
        await screen.findByText("First draft");

        fireEvent.click(
            screen.getAllByRole("button", { name: /for good|forever|permanent|delete/i })[0]!
        );
        const dialog = await screen.findByRole("dialog");
        const confirm = [...dialog.querySelectorAll("button")].at(-2)!;
        await act(async () => void fireEvent.click(confirm));

        expect(screen.queryByText("First draft")).toBeNull();
        expect(screen.getByText("Second draft")).toBeTruthy();
        expect(screen.queryByRole("dialog")).toBeNull();

        await act(async () => answers[0]!({ error: "That could not be deleted" }));
        const names = screen.getAllByText(/draft$/).map((one) => one.textContent);
        expect(names).toEqual(["First draft", "Second draft"]);
        expect(screen.getByText("That could not be deleted")).toBeTruthy();
    });
});

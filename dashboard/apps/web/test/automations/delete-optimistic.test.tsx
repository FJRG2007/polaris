// @vitest-environment jsdom

/** Deleting an automation from the list takes its row at once, and a refusal puts
 *  it back where it was. */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ToastProvider } from "@polaris/ui";
import { AutomationsList } from "@/app/(app)/automations/automations-list";

const answers: ((value: { ok: boolean; error?: string }) => void)[] = [];
const row = (id: string, name: string) => ({
    id,
    name,
    enabled: false,
    published: false,
    triggers: [],
    owner: null,
    tags: [],
    folderId: null,
    origin: null,
    originRef: null,
    shared: false,
    lastRunAt: null,
    lastRunStatus: null,
    updatedAt: "2026-01-01T00:00:00.000Z"
});

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
    usePathname: () => "/automations"
}));
vi.mock("@/components/paged-list/virtual-table-body", () => ({
    VirtualTableBody: ({
        items,
        renderRow
    }: {
        items: readonly unknown[];
        renderRow: (item: unknown, virtual: object) => React.ReactNode;
    }) => <tbody>{items.map((item) => renderRow(item, {}))}</tbody>
}));
vi.mock("@/components/access/share-dialog", () => ({ ShareDialog: () => null }));
vi.mock("@/app/(app)/automations/bulk-share-dialog", () => ({ BulkShareDialog: () => null }));
vi.mock("@/app/(app)/automations/create-dialog", () => ({ CreateDialog: () => null }));
vi.mock("@/app/(app)/automations/list-dialogs", () => ({
    FoldersDialog: () => null,
    TagsDialog: () => null
}));
vi.mock("@/app/(app)/automations/transfer-dialogs", () => ({
    ImportDialog: () => null,
    SaveTemplateDialog: () => null,
    downloadJson: vi.fn()
}));
vi.mock("@/app/(app)/automations/transfer-actions", () => ({ exportAction: vi.fn() }));
vi.mock("@/app/(app)/automations/actions", () => ({
    automationShelfAction: async () => ({
        ok: true,
        total: 2,
        canEdit: true,
        canRun: true,
        canManage: true,
        folders: [],
        tags: [],
        origins: [],
        folderCounts: {}
    }),
    automationPageAction: async () => ({
        ok: true,
        items: [row("one", "Night lights"), row("two", "Morning heat")],
        next: null
    }),
    deleteAutomationAction: () => new Promise((resolve) => answers.push(resolve)),
    bulkAutomationsAction: vi.fn(),
    duplicateAutomationAction: vi.fn(),
    moveToFolderAction: vi.fn(),
    runNowAction: vi.fn(),
    setEnabledAction: vi.fn(),
    setTagsAction: vi.fn()
}));

afterEach(cleanup);

describe("deleting an automation", () => {
    it("drops the row before the answer and restores it, in place, on a refusal", async () => {
        render(
            <ToastProvider>
                <AutomationsList />
            </ToastProvider>,
            { wrapper: MessagesWrapper }
        );
        await screen.findByText("Night lights");

        await act(async () => {
            const menu = screen.getByRole("button", { name: "More for Night lights" });
            fireEvent.keyDown(menu, { key: "Enter" });
        });
        await act(
            async () =>
                void fireEvent.click(await screen.findByRole("menuitem", { name: /delete/i }))
        );
        const dialog = await screen.findByRole("dialog");
        const confirm = [...dialog.querySelectorAll("button")].find((one) =>
            /delete/i.test(one.textContent ?? "")
        )!;
        await act(async () => void fireEvent.click(confirm));

        expect(screen.queryByText("Night lights")).toBeNull();
        expect(screen.queryByRole("dialog")).toBeNull();

        await act(async () => answers[0]!({ ok: false, error: "Not yours to delete" }));
        const names = screen
            .getAllByText(/^(Night lights|Morning heat)$/)
            .map((one) => one.textContent);
        expect(names).toEqual(["Night lights", "Morning heat"]);
        expect(screen.getByText("Not yours to delete")).toBeTruthy();
    });
});

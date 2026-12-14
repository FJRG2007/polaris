// @vitest-environment jsdom

/**
 * The filters table as somebody uses it: dragging a filter into place and
 * having it put back when the server refuses, an organization's filter shown
 * read only, the search that narrows the list, and a file imported after its
 * preview.
 */

import * as core from "@polaris/core";
import { ToastProvider } from "@polaris/ui";
import { MessagesWrapper } from "../../setup/i18n";
import type { MailFilterView } from "@/lib/mailbox/filters";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
    useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/lib/session", () => ({}));
vi.mock("@/lib/auth", () => ({}));

const reorderFiltersAction = vi.fn(
    async (..._args: unknown[]): Promise<Record<string, unknown>> => ({})
);
const importFiltersAction = vi.fn(
    async (..._args: unknown[]): Promise<Record<string, unknown>> => ({
        result: { created: 1, skipped: [] }
    })
);
vi.mock("@/app/(app)/mail/settings/rules/actions", () => ({
    saveFilterAction: async () => ({}),
    setFilterEnabledAction: async () => ({}),
    deleteFilterAction: async () => ({}),
    reorderFiltersAction: (...args: unknown[]) => reorderFiltersAction(...args),
    duplicateFilterAction: async () => ({}),
    runFilterAction: async () => ({}),
    exportFiltersAction: async () => ({}),
    importFiltersAction: (...args: unknown[]) => importFiltersAction(...args),
    acceptSharedFilterAction: async () => ({})
}));
vi.mock("@/app/(app)/mail/actions", () => ({ previewFilterAction: async () => ({}) }));
vi.mock("@/components/access/share-dialog", () => ({ ShareDialog: () => null }));

const { RulesView } = await import("@/app/(app)/mail/settings/rules/rules-view");

const ACC1 = "00000000-0000-4000-8000-00000000acc1";
const ACC2 = "00000000-0000-4000-8000-00000000acc2";
const ORG = "00000000-0000-4000-8000-0000000000c1";

function filter(
    id: string,
    name: string,
    value: string,
    extra: Partial<MailFilterView> = {}
): MailFilterView {
    return {
        id,
        name,
        enabled: true,
        definition: {
            triggers: [{ id: "trig1", kind: "arrival" }],
            conditions: {
                match: "all",
                groups: [
                    {
                        id: "grp1",
                        match: "all",
                        items: [{ id: "cnd1", kind: "subject", operator: "contains", value }]
                    }
                ]
            },
            actions: [{ id: "stp1", kind: "archive" }]
        },
        position: 0,
        matchCount: 0,
        lastRunAt: null,
        owner: { kind: "me" },
        scope: { kind: "all" },
        editable: true,
        ...extra
    };
}

const FIRST = filter("f1", "Receipts fixture", "receipt");
const SECOND = filter("f2", "Newsletters fixture", "newsletter");
const FROM_ORG = filter("o1", "Org fixture filter", "security alert", {
    owner: { kind: "org", orgId: ORG },
    editable: false
});

function draw(filters: MailFilterView[]) {
    render(
        <ToastProvider>
            <RulesView
                mailboxes={[
                    { id: ACC1, address: "one@example.com", label: "" },
                    { id: ACC2, address: "two@example.com", label: "" }
                ]}
                folders={[]}
                labels={[]}
                filters={filters}
                orgs={[{ id: ORG, name: "Example Org", manages: false, mailboxes: [] }]}
                shared={[]}
                forwardTargets={[]}
            />
        </ToastProvider>,
        { wrapper: MessagesWrapper }
    );
}

const wait = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));

/** The names down the table, in order. */
function order(): string[] {
    return screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.querySelector("td:nth-child(3) .font-medium")?.textContent ?? "");
}

function drag(from: HTMLElement, to: HTMLElement) {
    const held = new Map<string, string>();
    const dataTransfer = {
        setData: (kind: string, value: string) => held.set(kind, value),
        getData: (kind: string) => held.get(kind) ?? ""
    };
    fireEvent.dragStart(from, { dataTransfer });
    fireEvent.dragOver(to, { dataTransfer });
    fireEvent.drop(to, { dataTransfer });
}

beforeEach(() => {
    reorderFiltersAction.mockClear();
    importFiltersAction.mockClear();
});
afterEach(cleanup);

describe("the order", () => {
    it("is changed by dragging a row, sent as the owner's order, and put back when refused", async () => {
        reorderFiltersAction.mockResolvedValueOnce({ error: "That rule is not on this mailbox." });
        draw([FIRST, SECOND]);
        const [, first, second] = screen.getAllByRole("row");
        await act(async () => drag(first!, second!));
        expect(reorderFiltersAction).toHaveBeenCalledWith({
            owner: { kind: "me" },
            ids: ["f2", "f1"]
        });
        await wait();
        expect(order()).toEqual([FIRST.name, SECOND.name]);
    });

    it("keeps the new order when the server takes it", async () => {
        draw([FIRST, SECOND]);
        const [, first, second] = screen.getAllByRole("row");
        await act(async () => drag(first!, second!));
        await wait();
        expect(order()).toEqual([SECOND.name, FIRST.name]);
    });

    it("cannot be changed while the list is searched, and says why", async () => {
        draw([FIRST, SECOND]);
        fireEvent.change(screen.getByRole("searchbox", { name: "Search filters" }), {
            target: { value: "newsletter" }
        });
        await wait();
        expect(order()).toEqual([SECOND.name]);
        expect(
            screen.getByText(/Clear the search and filters to drag filters into order/)
        ).toBeTruthy();
        const [, only] = screen.getAllByRole("row");
        expect(only!.getAttribute("draggable")).toBe("false");
    });
});

describe("an organization's filter", () => {
    it("runs first and is read only to somebody who does not run its mail", async () => {
        draw([FROM_ORG, FIRST]);
        expect(order()).toEqual([FROM_ORG.name, FIRST.name]);
        const row = screen.getAllByRole("row")[1]!;
        expect(within(row).getByText("From your organization, Example Org")).toBeTruthy();
        expect(within(row).queryByRole("button", { name: FROM_ORG.name })).toBeNull();
        expect((within(row).getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
        expect(row.getAttribute("draggable")).toBe("false");
        // Nothing to drop it next to either: it cannot take a personal filter's place.
        const [, orgRow, mine] = screen.getAllByRole("row");
        await act(async () => drag(mine!, orgRow!));
        expect(reorderFiltersAction).not.toHaveBeenCalled();
    });
});

describe("importing", () => {
    it("previews what a file will create and imports it with the labels it names made new", async () => {
        draw([FIRST]);
        const file = core.mailFilterFile([
            {
                name: "Bills fixture",
                enabled: true,
                definition: {
                    triggers: [{ id: "trig1", kind: "arrival" }],
                    conditions: {
                        match: "all",
                        groups: [
                            {
                                id: "grp1",
                                match: "all",
                                items: [
                                    {
                                        id: "cnd1",
                                        kind: "subject",
                                        operator: "contains",
                                        value: "bill"
                                    }
                                ]
                            }
                        ]
                    },
                    actions: [{ id: "stp1", kind: "label", labelName: "Bills" }]
                }
            }
        ]);
        const input = screen.getByLabelText("Choose a filters file") as HTMLInputElement;
        const upload = new File([JSON.stringify(file)], "filters.json", {
            type: "application/json"
        });
        await act(async () => {
            fireEvent.change(input, { target: { files: [upload] } });
        });
        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).getByText("Import 1 filter", { selector: "h2" })).toBeTruthy();
        expect(within(dialog).getByText("Bills fixture")).toBeTruthy();
        await act(async () => {
            fireEvent.click(within(dialog).getByRole("button", { name: "Import 1 filter" }));
        });
        expect(importFiltersAction).toHaveBeenCalledWith(
            expect.objectContaining({
                scope: { kind: "all" },
                labels: { bills: { kind: "create" } },
                folders: {},
                file: expect.objectContaining({ format: core.MAIL_FILTER_FILE_FORMAT })
            })
        );
    });

    it("refuses a file that is not a filters file, before any preview", async () => {
        draw([FIRST]);
        const input = screen.getByLabelText("Choose a filters file") as HTMLInputElement;
        const upload = new File(
            [JSON.stringify({ format: "other", version: 1, filters: [] })],
            "x.json"
        );
        await act(async () => {
            fireEvent.change(input, { target: { files: [upload] } });
        });
        await wait();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(await screen.findByText("That file cannot be imported.")).toBeTruthy();
    });
});

// @vitest-environment jsdom

/**
 * "Filter messages like this", from an open message to a saved filter.
 *
 * The reading pane's menu leads to the filters screen with the filter editor
 * already open, written from the message: its sender, and a subject of the same
 * shape. The editor shows what that shape is before it is saved, holds both
 * conditions in one group that needs all of them, and saves exactly what it
 * shows.
 */

import { MessagesWrapper } from "../setup/i18n";
import { filterLikeHref } from "@/app/(app)/mail/thread-view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

let query = new URLSearchParams();
vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
    useSearchParams: () => query
}));
vi.mock("@/lib/session", () => ({}));
vi.mock("@/lib/auth", () => ({}));
const saveRuleAction = vi.fn(async (..._args: unknown[]) => ({ id: "r1" }));
const previewFilterAction = vi.fn(async (..._args: unknown[]) => ({
    preview: {
        matched: 3,
        scanned: 120,
        complete: true,
        sample: [
            {
                id: "m1",
                threadId: "t1",
                subject: "[acme/web] Run failed: CI - main (9b1e0d4)",
                from: { name: "GitHub", address: "notifications@github.example" },
                sentAt: "2026-11-29T10:00:00.000Z"
            }
        ]
    }
}));
vi.mock("@/app/(app)/mail/settings/rules/actions", () => ({
    saveFilterAction: (...args: unknown[]) => saveRuleAction(...args),
    deleteFilterAction: async () => ({}),
    duplicateFilterAction: async () => ({}),
    reorderFiltersAction: async () => ({}),
    runFilterAction: async () => ({}),
    setFilterEnabledAction: async () => ({}),
    exportFiltersAction: async () => ({}),
    importFiltersAction: async () => ({}),
    acceptSharedFilterAction: async () => ({})
}));
vi.mock("@/app/(app)/mail/actions", () => ({
    previewFilterAction: (...args: unknown[]) => previewFilterAction(...args)
}));

const { RulesView } = await import("@/app/(app)/mail/settings/rules/rules-view");

/** The reader's two mailboxes, as fixture ids. */
const ACC1 = "00000000-0000-4000-8000-00000000acc1";
const ACC2 = "00000000-0000-4000-8000-00000000acc2";

function screenFor(params: URLSearchParams) {
    query = params;
    render(
        <MessagesWrapper>
            <RulesView
                mailboxes={[
                    { id: ACC1, address: "other@example.com", label: "" },
                    { id: ACC2, address: "me@example.com", label: "" }
                ]}
                folders={[]}
                labels={[]}
                filters={[]}
                orgs={[]}
                shared={[]}
                forwardTargets={[]}
            />
        </MessagesWrapper>
    );
}

const SUBJECT = "[acme/api] Run failed: CI - main (3f2a9c1)";

beforeEach(() => {
    saveRuleAction.mockClear();
    previewFilterAction.mockClear();
});
afterEach(cleanup);

describe("filter messages like this", () => {
    it("is a link to the filters screen carrying the mailbox, the sender and the subject", () => {
        const href = filterLikeHref(ACC2, "notifications@github.example", SUBJECT);
        const url = new URL(href, "https://polaris.example");
        expect(url.pathname).toBe("/mail/settings/rules");
        expect(url.searchParams.get("account")).toBe(ACC2);
        expect(url.searchParams.get("from")).toBe("notifications@github.example");
        expect(url.searchParams.get("similar")).toBe(SUBJECT);
    });

    it("opens the form on that mailbox, written from the message, and shows the shape", () => {
        screenFor(
            new URLSearchParams({
                account: ACC2,
                from: "notifications@github.example",
                similar: SUBJECT
            })
        );
        const values = screen.getAllByRole("textbox", {
            name: "What to look for"
        }) as HTMLInputElement[];
        expect(values.map((one) => one.value)).toEqual(["notifications@github.example", SUBJECT]);
        expect(
            screen.getByText(/Matches subjects shaped like: \[\*\] run failed: ci - main \(\*\)/)
        ).toBeTruthy();
    });

    it("saves both conditions, all of which have to hold", async () => {
        screenFor(
            new URLSearchParams({
                account: ACC2,
                from: "notifications@github.example",
                similar: SUBJECT
            })
        );
        // A new filter also applies to what is already in the inbox, and says
        // how much before it does.
        expect(
            await screen.findByText("3 messages there match now.", {}, { timeout: 3000 })
        ).toBeTruthy();
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Save the filter" }));
        });
        expect(saveRuleAction).not.toHaveBeenCalled();
        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).getByText("Apply to 3 messages in the inbox?")).toBeTruthy();
        await act(async () => {
            fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
        });
        expect(saveRuleAction).toHaveBeenCalledWith(
            null,
            expect.objectContaining({
                // On the mailbox the message was in.
                scope: { kind: "selected", mailboxes: [ACC2] },
                filter: expect.objectContaining({
                    definition: expect.objectContaining({
                        triggers: [expect.objectContaining({ kind: "arrival" })],
                        conditions: {
                            match: "all",
                            groups: [
                                expect.objectContaining({
                                    match: "all",
                                    items: [
                                        expect.objectContaining({
                                            kind: "from",
                                            operator: "is",
                                            value: "notifications@github.example",
                                            part: "address"
                                        }),
                                        expect.objectContaining({
                                            kind: "subject",
                                            operator: "similar",
                                            value: SUBJECT
                                        })
                                    ]
                                })
                            ]
                        }
                    })
                })
            })
        );
    });

    it("will not save a similar-subject condition that would match nothing, and says why", () => {
        screenFor(new URLSearchParams({ account: ACC2, similar: "#42" }));
        expect(screen.getByText(/would match nothing/)).toBeTruthy();
        expect(
            screen.getByRole("button", { name: "Save the filter" }).getAttribute("aria-disabled")
        ).toBe("true");
    });

    it("carries the sender's name, which names a filter written without a subject", () => {
        const href = filterLikeHref(ACC2, "jose@acme.example", "", "José Álvarez");
        const url = new URL(href, "https://polaris.example");
        expect(url.searchParams.get("name")).toBe("José Álvarez");
        screenFor(url.searchParams);
        expect((screen.getByRole("textbox", { name: "Name it" }) as HTMLInputElement).value).toBe(
            "Messages from José Álvarez"
        );
    });

    it("explains the filter beside the form and names what in the inbox it catches", async () => {
        vi.useFakeTimers();
        try {
            screenFor(
                new URLSearchParams({
                    account: ACC2,
                    from: "notifications@github.example",
                    similar: SUBJECT
                })
            );
            expect(screen.getByText("What this filter does")).toBeTruthy();
            expect(
                screen.getByText(
                    /If the sender \(address only\) is exactly "notifications@github\.example"/
                )
            ).toBeTruthy();
            // Asked once the filter has stopped changing, with its conditions only.
            expect(previewFilterAction).not.toHaveBeenCalled();
            await act(async () => {
                await vi.advanceTimersByTimeAsync(700);
            });
            expect(previewFilterAction).toHaveBeenCalledTimes(1);
            expect(previewFilterAction.mock.calls[0]![0]).toBe(ACC2);
            expect(previewFilterAction.mock.calls[0]![1]).toEqual(
                expect.objectContaining({ match: "all" })
            );
            expect(screen.getByText("3 of 120 messages match.")).toBeTruthy();
            const row = screen.getByRole("link", { name: /Run failed: CI - main \(9b1e0d4\)/ });
            expect(row.getAttribute("href")).toBe("/mail/t/t1");
            expect(row.getAttribute("target")).toBe("_blank");
        } finally {
            vi.useRealTimers();
        }
    });

    it("waits for the conditions to be finished before looking at the inbox", async () => {
        vi.useFakeTimers();
        try {
            screenFor(new URLSearchParams({ account: ACC2, from: "a@example.com" }));
            const value = screen.getByRole("textbox", { name: "What to look for" });
            fireEvent.change(value, { target: { value: "" } });
            await act(async () => {
                await vi.advanceTimersByTimeAsync(700);
            });
            expect(
                screen.getByText("Finish the conditions to see which messages it catches.")
            ).toBeTruthy();
            expect(previewFilterAction).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it("opens on a plain screen when nothing asked for a filter", () => {
        screenFor(new URLSearchParams());
        expect(screen.queryByRole("button", { name: "Save the filter" })).toBeNull();
    });
});

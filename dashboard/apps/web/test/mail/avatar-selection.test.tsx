// @vitest-environment jsdom

/**
 * Picking conversations by their sender's face, with no checkbox column.
 *
 * The face on the left of each row is the row's checkbox: a pointer resting on
 * it turns it into one and a click ticks it; on a touch screen a held finger
 * picks the row and starts picking, after which a tap picks or unpicks instead
 * of opening. The header then says how many are picked, offers Select all, and
 * has the way out. Rendered as the real list screen, with the server and the
 * list's fetch stood in for.
 */

import * as core from "@polaris/core";
import { ToastProvider } from "@polaris/ui";
import { MessagesWrapper } from "../setup/i18n";
import type { MailThreadView } from "@/lib/mailbox/views";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const navigation = vi.hoisted(() => ({ pushed: [] as string[] }));

vi.mock("next/navigation", () => ({
    useSearchParams: () => new URLSearchParams(),
    usePathname: () => "/mail",
    useRouter: () => ({
        refresh: () => undefined,
        push: (to: string) => navigation.pushed.push(to),
        replace: (to: string) => navigation.pushed.push(to)
    })
}));

vi.mock("@/app/(app)/mail/address", async (load) => ({
    ...(await load<typeof import("@/app/(app)/mail/address")>()),
    goShallow: (to: string) => navigation.pushed.push(to)
}));

vi.mock("@/lib/auth", () => ({}));
vi.mock("@/lib/session", () => ({}));

const ACCOUNT = "0190c1d2-0000-7000-8000-000000000001";

vi.mock("@/app/(app)/mail/mail-shell", () => ({
    useMail: () => ({
        accounts: [{ id: ACCOUNT, address: "owner@example.test", state: "ok" }],
        accountColor: () => "#888888",
        askFolderRole: () => undefined,
        composing: false,
        folders: [],
        identities: [],
        labels: [],
        nudgeUnread: () => ({ settle: () => undefined, abandon: () => undefined }),
        openComposer: () => undefined,
        refresh: () => undefined,
        refreshMailbox: () => undefined,
        registerFiler: () => undefined,
        reloadLists: () => undefined,
        revision: 0,
        shelf: "personal"
    })
}));

vi.mock("@/app/(app)/mail/actions", () => {
    const done = async () => ({ done: 1 });
    return new Proxy({}, { get: (_target, key) => (key === "then" ? undefined : done) });
});

function thread(at: number): MailThreadView {
    return {
        id: `0190c1d2-0000-7000-8000-0000000000f${at}`,
        accountId: ACCOUNT,
        subject: `Fixture subject ${at}`,
        snippet: "",
        participants: [{ name: `Sender ${at}`, address: `sender${at}@example.test` }],
        messageCount: 1,
        unreadCount: 0,
        starred: false,
        important: false,
        pinned: false,
        muted: false,
        hasAttachments: false,
        size: 0,
        lastMessageAt: `2026-01-0${at}T10:00:00.000Z`,
        unsubscribe: "",
        unsubscribeKind: "",
        unsubscribeSource: "",
        labels: [],
        leadMessageId: `0190c1d2-0000-7000-8000-0000000000e${at}`
    };
}

const THREADS = [thread(1), thread(2), thread(3)];

vi.mock("@/app/(app)/mail/use-mail-list", () => ({
    LIST_NOT_LOADED: "That list could not be loaded.",
    warmThread: () => undefined,
    useMailList: () => ({
        threads: THREADS,
        cursor: "",
        requestedAt: 1,
        key: "personal.role=inbox",
        loading: false,
        refreshing: false,
        failed: null
    }),
    useMailThread: () => ({ answer: null, loading: false })
}));

const { MailView } = await import("@/app/(app)/mail/mail-view");

const PAGE = {
    accountId: null,
    folderId: null,
    role: "inbox",
    labelId: null,
    unreadOnly: false,
    readOnly: false,
    starredOnly: false,
    importantOnly: false,
    snoozedOnly: false,
    withAttachments: false,
    category: "",
    sort: core.DEFAULT_MAIL_SORT,
    query: ""
};

function show() {
    render(
        <MessagesWrapper>
            <ToastProvider>
                <MailView
                    context={{
                        title: "Inbox",
                        emptyTitle: "Nothing here",
                        emptyBody: "",
                        canArchive: true,
                        permanentDelete: false,
                        restorable: false,
                        emptyRole: ""
                    }}
                    openThreadId=""
                    page={PAGE}
                    categorised={false}
                    preferences={core.MAIL_PREF_DEFAULTS}
                    fixedFilter=""
                />
            </ToastProvider>
        </MessagesWrapper>
    );
}

/** The face of a row, which is its checkbox. */
function face(at: number): HTMLElement {
    return screen.getByRole("button", { name: `Select the conversation Fixture subject ${at}` });
}

function row(at: number): HTMLElement {
    const found = document.querySelector<HTMLElement>(`[data-thread-row="${THREADS[at - 1]?.id}"]`);
    if (!found) throw new Error(`no row ${at}`);
    return found;
}

function picked(): boolean[] {
    return [1, 2, 3].map((at) => face(at).getAttribute("aria-pressed") === "true");
}

beforeEach(() => {
    navigation.pushed.length = 0;
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("the face is the checkbox", () => {
    it("draws no checkbox column on any row", () => {
        show();
        const list = row(1).closest("ul") ?? document.body;
        expect(within(list).queryAllByRole("checkbox")).toEqual([]);
        expect(picked()).toEqual([false, false, false]);
    });

    it("turns into a box under a mouse, and a click ticks it", () => {
        show();
        expect(face(2).dataset.face).toBe("face");
        fireEvent.pointerEnter(face(2), { pointerType: "mouse" });
        expect(face(2).dataset.face).toBe("check");
        fireEvent.pointerLeave(face(2));
        expect(face(2).dataset.face).toBe("face");

        fireEvent.click(face(2));
        expect(picked()).toEqual([false, true, false]);
        // A ticked row keeps the tick in the face's place, and nothing opened.
        expect(face(2).dataset.face).toBe("check");
        expect(navigation.pushed).toEqual([]);
        expect(screen.getByText("1 selected")).toBeTruthy();
    });

    it("is a toggle a keyboard can reach and press", () => {
        show();
        face(1).focus();
        expect(document.activeElement).toBe(face(1));
        fireEvent.click(face(1));
        fireEvent.click(face(1));
        expect(picked()).toEqual([false, false, false]);
    });
});

describe("a held finger on a touch screen", () => {
    it("picks the row, and then a tap picks or unpicks instead of opening", () => {
        vi.useFakeTimers();
        show();
        const link = (at: number) => within(row(at)).getAllByRole("link")[0] as HTMLElement;

        fireEvent.pointerDown(row(1), { pointerType: "touch", clientX: 10, clientY: 10 });
        act(() => vi.advanceTimersByTime(500));
        fireEvent.pointerUp(row(1), { pointerType: "touch" });
        // The click a long press ends with does not open the conversation.
        fireEvent.click(link(1));
        expect(picked()).toEqual([true, false, false]);
        expect(navigation.pushed).toEqual([]);

        // Picking now: a tap picks another row, and a second tap unpicks it.
        fireEvent.pointerDown(row(3), { pointerType: "touch", clientX: 10, clientY: 90 });
        fireEvent.pointerUp(row(3), { pointerType: "touch" });
        fireEvent.click(link(3));
        expect(picked()).toEqual([true, false, true]);
        fireEvent.pointerDown(row(3), { pointerType: "touch", clientX: 10, clientY: 90 });
        fireEvent.pointerUp(row(3), { pointerType: "touch" });
        fireEvent.click(link(3));
        expect(picked()).toEqual([true, false, false]);
        expect(navigation.pushed).toEqual([]);

        // Unpicking the last one ends it: a tap opens again.
        fireEvent.click(face(1));
        fireEvent.pointerDown(row(2), { pointerType: "touch", clientX: 10, clientY: 50 });
        fireEvent.pointerUp(row(2), { pointerType: "touch" });
        fireEvent.click(link(2));
        expect(picked()).toEqual([false, false, false]);
        expect(navigation.pushed).toHaveLength(1);
    });

    it("opens More on the row it just picked, with no tap in between", async () => {
        vi.useFakeTimers();
        show();
        fireEvent.pointerDown(row(1), { pointerType: "touch", clientX: 10, clientY: 10 });
        act(() => vi.advanceTimersByTime(500));
        // The browser's own answer to the hold is the pick, not a menu.
        fireEvent.contextMenu(row(1), { clientX: 10, clientY: 10 });
        expect(screen.queryByRole("menu")).toBeNull();
        // A long press on a phone often ends with no click at all.
        fireEvent.pointerUp(row(1), { pointerType: "touch" });
        act(() => vi.advanceTimersByTime(1000));
        vi.useRealTimers();
        expect(picked()).toEqual([true, false, false]);

        fireEvent.click(screen.getAllByRole("button", { name: "More actions" })[1] as HTMLElement);
        expect(await screen.findByRole("menu")).toBeTruthy();
    });

    it("is a scroll, not a hold, once the finger moves", () => {
        vi.useFakeTimers();
        show();
        fireEvent.pointerDown(row(2), { pointerType: "touch", clientX: 10, clientY: 10 });
        fireEvent.pointerMove(row(2), { pointerType: "touch", clientX: 10, clientY: 60 });
        act(() => vi.advanceTimersByTime(800));
        expect(picked()).toEqual([false, false, false]);
    });
});

describe("the header while picking", () => {
    it("selects everything, and the X leaves", async () => {
        show();
        fireEvent.click(face(1));
        const all = screen.getByRole("button", { name: "Select all" });
        expect(all.getAttribute("aria-pressed")).toBe("false");
        fireEvent.click(all);
        expect(picked()).toEqual([true, true, true]);
        expect(
            screen.getByRole("button", { name: "Select all" }).getAttribute("aria-pressed")
        ).toBe("true");
        expect(screen.getByText("3 selected")).toBeTruthy();
        // Every action is still offered: the header's on a wide screen, the
        // bar's on a phone - the same buttons, twice in the document.
        expect(screen.getAllByRole("button", { name: "Move to trash" }).length).toBeGreaterThan(0);
        expect(screen.getAllByRole("button", { name: "More actions" })).toHaveLength(2);

        // More opens the row's own menu, about the selection - what a right
        // click opens, for a phone that has none.
        fireEvent.click(screen.getAllByRole("button", { name: "More actions" })[0] as HTMLElement);
        expect(await screen.findByRole("menu")).toBeTruthy();
        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

        fireEvent.click(screen.getByRole("button", { name: "Clear the selection" }));
        expect(picked()).toEqual([false, false, false]);
        expect(screen.queryByRole("button", { name: "Select all" })).toBeNull();
        expect(screen.queryByRole("toolbar")).toBeNull();
    });
});

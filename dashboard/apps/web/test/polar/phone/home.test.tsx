// @vitest-environment jsdom
/**
 * The phone screens: the feed's rows by swipe and by button, what can be taken
 * back, and the switcher between tabs.
 */

import { ToastProvider } from "@polaris/ui";
import { MessagesWrapper } from "../../setup/i18n";
import { PhoneHome } from "@/components/polar/phone/home";
import { buildFeed, type FeedItem } from "@/lib/polar/phone/feed";
import { usePhoneActions } from "@/components/polar/phone/actions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ownsSwipe, PhoneSessionHeader } from "@/components/polar/phone/session";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    usePathname: () => "/polar",
    useRouter: () => ({ push: () => undefined })
}));

const item = (id: string, extra: Partial<FeedItem> = {}): FeedItem => ({
    kind: "chat",
    id,
    title: `Chat ${id}`,
    note: "",
    at: "2027-01-01T10:00:00.000Z",
    state: "unread",
    unread: true,
    pinned: false,
    cli: null,
    live: false,
    snoozedUntil: null,
    aside: false,
    woke: false,
    ...extra
});

const sidebar = {
    setPinned: vi.fn(async () => true),
    setArchived: vi.fn(async () => true),
    rename: vi.fn(async () => true),
    remove: vi.fn(async () => true)
};
const open = vi.fn();
const onList = vi.fn();

function Harness({ items }: { items: FeedItem[] }) {
    const actions = usePhoneActions({
        history: { rows: [] } as never,
        sidebar: sidebar as never,
        canManage: true,
        refreshCode: () => undefined,
        open
    });
    return (
        <>
            <PhoneHome
                list="feed"
                onList={onList}
                feed={buildFeed(items)}
                items={items}
                loading={false}
                codeShown
                codeOpen
                agents={null}
                moreSessions={false}
                moreChats={false}
                onMoreSessions={() => undefined}
                onMoreChats={() => undefined}
                onSearch={() => undefined}
                onNew={() => undefined}
                actions={actions}
            />
            {actions.overlays}
        </>
    );
}

const draw = (items: FeedItem[]) =>
    render(
        <MessagesWrapper>
            <ToastProvider>
                <Harness items={items} />
            </ToastProvider>
        </MessagesWrapper>
    );

const fetched = vi.fn(async () => new Response(JSON.stringify({ ok: true, marks: [] })));

beforeEach(() => {
    vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

const touch = { pointerType: "touch", isPrimary: true, pointerId: 1 };

describe("the phone feed on screen", () => {
    it("lists sections with their counts and the bar's badges", () => {
        draw([item("a", { state: "asking" }), item("b")]);
        expect(screen.getByRole("button", { name: /Needs you\s*1/ })).toBeTruthy();
        expect(screen.getByRole("button", { name: /Done\s*1/ })).toBeTruthy();
        const bar = screen.getByRole("navigation", { name: "Polar sections" });
        expect(within(bar).getByRole("button", { name: /Feed\s*1|1\s*Feed/ })).toBeTruthy();
        fireEvent.click(within(bar).getByRole("button", { name: /Code/ }));
        expect(onList).toHaveBeenCalledWith("code");
    });

    it("says so when nothing needs anybody", () => {
        draw([]);
        expect(screen.getByText("Nothing needs you right now.")).toBeTruthy();
    });

    it("opens the same actions by button, and archives with an undo", async () => {
        draw([item("a")]);
        fireEvent.click(screen.getByRole("button", { name: "Actions for Chat a" }));
        for (const name of ["Open", "Rename", "Pin", "Mark as read", "Snooze", "Set aside", "Archive", "Delete"])
            expect(screen.getByRole("button", { name: new RegExp(name, "i") })).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Archive" }));
        expect(sidebar.setArchived).toHaveBeenCalledWith("a", true);
        fireEvent.click(await screen.findByRole("button", { name: /Undo/ }));
        await waitFor(() => expect(sidebar.setArchived).toHaveBeenCalledWith("a", false));
    });

    it("marks read on a swipe to the right, saved for every device", async () => {
        draw([item("a")]);
        const row = screen.getByText("Chat a").closest("div.touch-pan-y")!;
        fireEvent.pointerDown(row, { ...touch, clientX: 10, clientY: 10 });
        fireEvent.pointerMove(row, { ...touch, clientX: 40, clientY: 10 });
        fireEvent.pointerMove(row, { ...touch, clientX: 120, clientY: 10 });
        fireEvent.pointerUp(row, touch);
        expect(open).not.toHaveBeenCalled();
        await waitFor(() =>
            expect(fetched).toHaveBeenCalledWith("/api/polar/marks", expect.objectContaining({ method: "PUT" }))
        );
    });

    it("uncovers pin and archive on a swipe to the left", () => {
        draw([item("a")]);
        const row = screen.getByText("Chat a").closest("div.touch-pan-y")!;
        fireEvent.pointerDown(row, { ...touch, clientX: 200, clientY: 10 });
        fireEvent.pointerMove(row, { ...touch, clientX: 170, clientY: 10 });
        fireEvent.pointerMove(row, { ...touch, clientX: 40, clientY: 10 });
        fireEvent.pointerUp(row, touch);
        fireEvent.click(screen.getByRole("button", { name: "Pin" }));
        expect(sidebar.setPinned).toHaveBeenCalledWith("a", true);
    });
});

describe("a tab on a phone", () => {
    it("switches and closes tabs from the full screen list", () => {
        const onTab = vi.fn();
        const onClose = vi.fn();
        const face = (title: string, state: "asking" | "working") => ({ icon: null, title, full: title, state });
        render(
            <MessagesWrapper>
                <PhoneSessionHeader
                    face={face("One", "asking")}
                    tabs={[
                        { id: "1", face: face("One", "asking") },
                        { id: "2", face: face("Two", "working") }
                    ]}
                    active="1"
                    session
                    slot={() => undefined}
                    onBack={() => undefined}
                    onTab={onTab}
                    onClose={onClose}
                    onNew={() => undefined}
                    onView={() => undefined}
                    onActions={null}
                />
            </MessagesWrapper>
        );
        fireEvent.click(screen.getByRole("button", { name: /Switch between 2 tabs/ }));
        expect(screen.getByRole("region", { name: "Needs you" })).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Close Two" }));
        expect(onClose).toHaveBeenCalledWith("2");
        fireEvent.click(screen.getByRole("button", { name: /^Two/ }));
        expect(onTab).toHaveBeenCalledWith("2");
    });

    it("leaves a sideways finger to whatever uses it", () => {
        const stop = document.createElement("main");
        stop.innerHTML = '<div class="xterm"><span></span></div><p></p>';
        expect(ownsSwipe(stop.querySelector("span"), stop)).toBe(true);
        expect(ownsSwipe(stop.querySelector("p"), stop)).toBe(false);
    });
});

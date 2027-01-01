// @vitest-environment jsdom
/**
 * The tree on screen: choosing several sessions and acting on them, a card's
 * menu, a repository turned into a project, and what the filters say.
 */

import { ToastProvider } from "@polaris/ui";
import { MessagesWrapper } from "../../setup/i18n";
import type { PolarCodeRow } from "@/lib/polar/code";
import type { PolarProjectRow } from "@/lib/polar/shared";
import { ProjectTree } from "@/components/polar/workbench/project-tree";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectSlot } from "@/components/polar/workbench/project-heading";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    usePathname: () => "/polar",
    useRouter: () => ({ push: () => undefined })
}));

vi.mock("@/components/agents/sessions/actions", () => ({
    forkSessionAction: async () => ({ ok: false, error: "invalid" })
}));

const row = (id: string, repo: string, state: string, extra: Partial<PolarCodeRow> = {}) =>
    ({
        id,
        title: `Task ${id}`,
        repo,
        branch: "fix",
        state,
        stateLabel: state,
        live: !["stopped", "failed"].includes(state),
        createdAt: `2026-12-31T10:00:0${id.length}.000Z`,
        cli: "claude",
        ...extra
    }) as PolarCodeRow;
const ROWS = [
    row("a", "acme/web", "stopped"),
    row("bb", "acme/web", "idle"),
    row("ccc", "acme/web", "stopped")
];
const MARKETING: PolarProjectRow = { id: "p1", name: "Marketing", instructions: "", repo: "" };

function setup(
    rows: PolarCodeRow[] = ROWS,
    projects: PolarProjectRow[] = [MARKETING],
    code = true
) {
    const history = {
        rows,
        more: false,
        loadingMore: false,
        loadMore: vi.fn(),
        remove: vi.fn(async () => true),
        rename: vi.fn(async () => true),
        act: vi.fn(async () => true),
        stop: vi.fn(async () => true)
    };
    const slot: ProjectSlot = {
        projects,
        pinned: null,
        chats: vi.fn((id: string) => <p>chats of {id}</p>),
        show: vi.fn(),
        onOrder: vi.fn(),
        choosing: false,
        clear: vi.fn(),
        newChat: vi.fn(),
        newProject: vi.fn(),
        edit: vi.fn(),
        share: vi.fn(),
        copy: vi.fn(),
        remove: vi.fn(),
        drags: () => true,
        dragged: () => ["t1"],
        file: vi.fn()
    };
    const calls = { onOpen: vi.fn(), onNew: vi.fn(), onUnread: vi.fn() };
    render(
        <MessagesWrapper>
            <ToastProvider>
                <ProjectTree
                    history={code ? history : null}
                    slot={slot}
                    canManage={code}
                    unread={new Set()}
                    current={null}
                    openTabs={new Set()}
                    {...calls}
                />
            </ToastProvider>
        </MessagesWrapper>
    );
    return { history, slot, ...calls };
}
const session = (id: string) => screen.getByRole("button", { name: `Task ${id}` });
const menuOf = async (button: HTMLElement) => {
    fireEvent.pointerDown(button, { button: 0, ctrlKey: false, pointerType: "mouse" });
    return screen.findByRole("menu");
};

beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ value: [] }), { status: 200 }))
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("choosing sessions", () => {
    it("opens on a plain press and chooses a stretch with Shift", async () => {
        const { history, onOpen } = setup();
        fireEvent.click(session("ccc"));
        expect(onOpen).toHaveBeenCalledTimes(1);
        fireEvent.click(session("a"), { shiftKey: true });
        expect(onOpen).toHaveBeenCalledTimes(1);
        const bar = screen.getByRole("toolbar");
        expect(within(bar).getByText("3 selected")).toBeTruthy();
        // The one still running is not archived, and the reader is told.
        fireEvent.click(within(bar).getByRole("button", { name: "Archive" }));
        expect(history.act).toHaveBeenCalledWith("archive", ["ccc", "a"]);
        expect(await screen.findByText("Running sessions stay in the list.")).toBeTruthy();
        await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
    });

    it("asks once before deleting several", () => {
        const { history } = setup();
        fireEvent.click(session("a"), { ctrlKey: true });
        fireEvent.click(session("bb"), { ctrlKey: true });
        fireEvent.keyDown(session("bb"), { key: "Delete" });
        expect(history.remove).not.toHaveBeenCalled();
        fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
        expect(history.remove.mock.calls.map(([id]) => id).sort()).toEqual(["a", "bb"]);
    });
});

describe("a session's menu", () => {
    it("pins, and stops one that runs instead of archiving it", async () => {
        const { history } = setup([row("a", "acme/web", "idle")]);
        const card = session("a").closest<HTMLElement>("[data-session-id]")!;
        const menu = await menuOf(
            within(card).getByRole("button", { name: "Conversation options" })
        );
        expect(within(menu).queryByText("Archive")).toBeNull();
        fireEvent.click(within(menu).getByText("Stop"));
        expect(history.stop).toHaveBeenCalledWith("a");
    });

    it("opens the pull request it made", () => {
        setup([
            row("a", "acme/web", "idle", { pull: { number: 418, url: "https://example.com/418" } })
        ]);
        const link = screen.getByRole("link", { name: /418/ });
        expect(link.getAttribute("href")).toBe("https://example.com/418");
    });
});

describe("projects", () => {
    it("reads a folder's chats only once it is opened", () => {
        const { slot } = setup();
        expect(slot.chats).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Marketing", expanded: false }));
        expect(slot.show).toHaveBeenLastCalledWith("p1", true);
        expect(screen.getByText("chats of p1")).toBeTruthy();
    });

    it("starts a task on the repository, and files a dropped chat under it", () => {
        const { slot, onNew } = setup();
        fireEvent.click(screen.getByRole("button", { name: "New task in web" }));
        expect(onNew).toHaveBeenCalledWith("acme/web");
        fireEvent.drop(screen.getByRole("group", { name: "web" }));
        expect(slot.file).toHaveBeenCalledWith(["t1"], {
            project: null,
            repo: "acme/web",
            name: "web"
        });
    });

    it("hides one and brings it back", async () => {
        setup();
        const web = screen.getByRole("group", { name: "web" });
        const menu = await menuOf(
            within(web).getAllByRole("button", { name: "Project options" })[0]!
        );
        fireEvent.click(within(menu).getByText("Hide from the list"));
        await waitFor(() => expect(screen.queryByRole("group", { name: "web" })).toBeNull());
        const options = await menuOf(screen.getByRole("button", { name: "List options" }));
        fireEvent.click(within(options).getByText("Show 1 hidden"));
        await waitFor(() => expect(screen.getByRole("group", { name: "web" })).toBeTruthy());
    });

    it("says when the filters leave nothing, and lets them go", () => {
        window.localStorage.setItem("polar.bench.view", JSON.stringify({ agent: "codex" }));
        setup(ROWS, []);
        expect(screen.getByText(/No sessions with these filters/)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
        expect(session("a")).toBeTruthy();
    });

    it("lists the folders of chats where Code is not open", () => {
        setup([], [MARKETING], false);
        expect(screen.getByRole("button", { name: "Marketing", expanded: false })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
        expect(screen.getByRole("button", { name: "New chat in Marketing" })).toBeTruthy();
    });
});

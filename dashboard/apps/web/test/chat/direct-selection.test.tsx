// @vitest-environment jsdom

/**
 * Picking several conversations in the direct-message list: the face is the
 * checkbox, Shift takes the run, and the bar acts on every one picked.
 */

import { MessagesWrapper } from "../setup/i18n";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bulk = vi.hoisted(() => ({
    changeDirectsAction: vi.fn(async (_input: unknown): Promise<{ error?: string }> => ({})),
    blockPeopleAction: vi.fn(async (_input: unknown): Promise<{ error?: string }> => ({}))
}));
vi.mock("@/app/(app)/chat/direct-bulk-actions", () => bulk);
vi.mock("next/navigation", () => ({
    useParams: () => ({}),
    usePathname: () => "/chat",
    useRouter: () => ({ push: () => undefined })
}));
vi.mock("@/lib/session", () => ({}));
vi.mock("@/lib/auth", () => ({}));
vi.mock("@/app/(app)/chat/use-chat-stream", () => ({ useChatStream: () => undefined }));
vi.mock("@/app/(app)/account/privacy/actions", () => ({
    blockPersonAction: async () => ({}),
    unblockPersonAction: async () => ({})
}));
vi.mock("@/app/(app)/chat/lock-actions", () => ({
    lockStateAction: async () => ({ hasCode: false, hideLocked: false })
}));
vi.mock("@/components/step-up-dialog", () => ({ StepUpDialog: () => null }));
vi.mock("@/app/(app)/chat/actions", () => ({
    messageRequestCountAction: async () => ({ count: 0 }),
    voicePresenceAction: async () => ({ inRoom: {} }),
    searchPeopleAction: async () => ({ people: [] }),
    listInvitesAction: async () => ({ invites: [] })
}));

let chatState: Record<string, unknown> = {};
vi.mock("@/app/(app)/chat/chat-context", () => ({ useChat: () => chatState }));

/** A ResizeObserver that reports whatever width the test sets. */
let width = 0;
const watching = new Set<(entries: { contentRect: { width: number } }[]) => void>();
class FakeResizeObserver {
    constructor(private readonly report: (entries: { contentRect: { width: number } }[]) => void) {}
    observe() {
        watching.add(this.report);
        this.report([{ contentRect: { width } }]);
    }
    disconnect() {
        watching.delete(this.report);
    }
    unobserve() {}
}
const { ChatSidebar } = await import("@/app/(app)/chat/chat-sidebar");

const at = new Date().toISOString();
const last = (authorId: string, body: string, ticks: { delivered: boolean; read: boolean }) => ({
    authorId,
    kind: "text",
    body,
    at,
    receipts: true,
    deleted: false,
    ...ticks
});
const conversation = (
    id: string,
    kind: "dm" | "group",
    name: string,
    others: { id: string; name: string }[],
    lastMessage: ReturnType<typeof last>
) => ({
    id,
    spaceId: null,
    categoryId: null,
    kind,
    name,
    topic: "",
    private: true,
    archived: false,
    lastMessageAt: at,
    unread: 0,
    muted: false,
    notifyLevel: "inherit",
    pinned: false,
    locked: false,
    hidden: false,
    mutedUntil: null,
    mayAdminister: false,
    mayChangePrivacy: false,
    mayModerate: false,
    mayPicture: false,
    mayPin: false,
    ownerId: null,
    membersMayEdit: true,
    membersMayInvite: true,
    mayInvite: true,
    membersMayMention: true,
    membersMaySend: true,
    maySend: true,
    advancedPrivacy: false,
    mayMentionRoom: true,
    slowmode: 0,
    userLimit: 0,
    contentMode: "default",
    ageConfirmed: true,
    others,
    gameLinks: [],
    last: lastMessage
});

beforeEach(() => {
    width = 0;
    watching.clear();
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    chatState = {
        viewerId: "ada",
        may: { spaces: true, groups: true, attach: true, call: false, meetings: false },
        channels: [
            conversation("dm-1", "dm", "Grace", [{ id: "grace", name: "Grace" }], {
                ...last("ada", "See you at nine", { delivered: true, read: true })
            }),
            conversation(
                "group-1",
                "group",
                "Lab",
                [
                    { id: "grace", name: "Grace" },
                    { id: "linus", name: "Linus" }
                ],
                last("linus", "Build is green", { delivered: false, read: false })
            )
        ],
        spaces: [],
        categories: [],
        activeSpaceId: null,
        setActiveSpaceId: () => undefined,
        refresh: () => undefined,
        change: async (
            _patches: unknown,
            call: () => Promise<{ error?: string } | void>
        ) => (await call())?.error ?? null,
        loaded: true,
        kept: false,
        loadFailed: false,
        blocked: new Set<string>(),
        friends: new Set<string>()
    };
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

const face = (name: string) => screen.getByRole("button", { name: `Select the chat with ${name}` });

describe("picking several direct messages", () => {
    it("picks with the face, all of a run with Shift, and lets go", () => {
        render(<ChatSidebar />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("toolbar")).toBeNull();
        fireEvent.click(face("Grace"));
        expect(face("Grace").getAttribute("aria-pressed")).toBe("true");
        expect(screen.getByRole("toolbar", { name: "1 selected" })).toBeTruthy();
        fireEvent.click(face("Lab"), { shiftKey: true });
        expect(screen.getByRole("toolbar", { name: "2 selected" })).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Clear the selection" }));
        expect(screen.queryByRole("toolbar")).toBeNull();
    });

    it("deletes every one picked, leaving the groups only when asked", async () => {
        render(<ChatSidebar />, { wrapper: MessagesWrapper });
        fireEvent.click(face("Grace"));
        fireEvent.click(screen.getByRole("button", { name: "Select all" }));
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        expect(await screen.findByText("Delete 2 chats?")).toBeTruthy();
        expect(bulk.changeDirectsAction).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("checkbox", { name: "Leave the group too" }));
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        await waitFor(() => expect(bulk.changeDirectsAction).toHaveBeenCalledTimes(1));
        const sent = bulk.changeDirectsAction.mock.calls[0]![0] as { channelIds: string[] };
        expect(sent).toMatchObject({ op: "delete", leaveIds: ["group-1"] });
        expect([...sent.channelIds].sort()).toEqual(["dm-1", "group-1"]);
        await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
    });

    it("blocks the people of one-to-one chats, and has nobody to block in a group", async () => {
        render(<ChatSidebar />, { wrapper: MessagesWrapper });
        fireEvent.click(face("Lab"));
        const block = () => screen.getByRole("button", { name: "Block" });
        expect(block().hasAttribute("disabled")).toBe(true);
        fireEvent.click(face("Grace"));
        fireEvent.click(block());
        expect(await screen.findByText("Block 1 person?")).toBeTruthy();
        fireEvent.click(block());
        await waitFor(() =>
            expect(bulk.blockPeopleAction).toHaveBeenCalledWith({ userIds: ["grace"] })
        );
    });

    it("keeps the rows picked when the server refuses", async () => {
        bulk.changeDirectsAction.mockResolvedValueOnce({ error: "no" });
        render(<ChatSidebar />, { wrapper: MessagesWrapper });
        fireEvent.click(face("Grace"));
        fireEvent.click(screen.getByRole("button", { name: "Pin to the top" }));
        await waitFor(() => expect(bulk.changeDirectsAction).toHaveBeenCalled());
        expect(screen.getByRole("toolbar", { name: "1 selected" })).toBeTruthy();
    });
});

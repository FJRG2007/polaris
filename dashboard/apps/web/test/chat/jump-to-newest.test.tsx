// @vitest-environment jsdom

/**
 * Coming back to the live end of a conversation is a read.
 *
 * A reader part way up the history is told what arrived below them rather than
 * being dragged to it, and one press takes them there. The press is where this
 * went wrong: a window that was never trimmed only has to scroll, and scrolling
 * does not change the list - so nothing told the server anything, and the channel
 * somebody was looking straight at stayed bold in the rail until the next message
 * happened to arrive.
 *
 * Pinned through the button, because that is the shape of the bug: the list is
 * identical before and after, and the read still has to happen.
 */

import { MessagesWrapper } from "../setup/i18n";
import userEvent from "@testing-library/user-event";
import { ChannelView } from "@/app/(app)/chat/channel-view";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The conversation, oldest first, as the channel is drawn. */
function message(id: string, authorId: string) {
    return {
        id,
        channelId: "c1",
        authorId,
        authorName: authorId,
        authorAvatar: null,
        body: `message ${id}`,
        kind: "text",
        attachments: [],
        reactions: [],
        replyCount: 0,
        lastReplyAt: null,
        parentId: null,
        quoted: null,
        forwarded: false,
        editedAt: null,
        deletedAt: null,
        starred: false,
        references: [],
        mine: authorId === "ada",
        preview: null,
        previewPending: false,
        receipt: null,
        createdAt: new Date(1_700_000_000_000).toISOString()
    };
}

const opened = [message("m1", "grace"), message("m2", "ada")];
let arrived: ReturnType<typeof message>[] = [];
let marked: { channelId: string; messageId: string }[] = [];
/** The live frames this screen is handed, kept so a test can push one. */
let onFrame: ((frame: unknown, context: { owner: boolean }) => void) | null = null;

// The pages are read through a route now; here they answer from the actions' mock.
vi.mock("@/app/(app)/chat/message-reads", async () => {
    const actions = await import("@/app/(app)/chat/actions");
    const read = actions as unknown as {
        readChannelAction: (channelId: string, before?: string, proof?: string | null) => Promise<unknown>;
        readSinceAction: (channelId: string, after: string | null, proof?: string | null) => Promise<unknown>;
    };
    return {
        readNewestPage: (channelId: string, proof?: string | null) => read.readChannelAction(channelId, undefined, proof),
        readOlderPage: (channelId: string, before: string, proof?: string | null) =>
            read.readChannelAction(channelId, before, proof),
        readSincePage: (channelId: string, after: string, proof?: string | null) =>
            read.readSinceAction(channelId, after, proof)
    };
});

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
    useSearchParams: () => new URLSearchParams()
}));

vi.mock("@/app/(app)/chat/emoji-actions", () => ({
    spaceEmojiAction: async () => ({ list: { emoji: [], manages: false } })
}));
// The chat lock reaches the server; nothing here is locked.
vi.mock("@/app/(app)/chat/lock-actions", () => ({
    lockStateAction: async () => ({ hasCode: false, hideLocked: false })
}));
vi.mock("@/components/step-up-dialog", () => ({ StepUpDialog: () => null }));
vi.mock("@/app/(app)/chat/actions", () => ({
    // Jumping to a message out of the window asks for the page around it.
    readAroundAction: async () => ({ error: "" }),
    // The conversation asks what this reader has waiting the moment it
    // opens. Nothing, here - but the module is mocked, so it has to be
    // said rather than assumed.
    listScheduledAction: async () => ({ scheduled: [] }),
    readChannelAction: async () => ({
        page: { messages: opened, olderThan: null, newerThan: null }
    }),
    readSinceAction: async () => ({ page: { messages: arrived } }),
    markChannelsReadAction: async () => ({}),
    receiptsAction: async () => ({ receipts: {} }),
    readThreadAction: async () => ({ messages: [] }),
    // The profile panel beside a direct message asks for this when it opens.
    profileAction: async () => ({}),
    voicePresenceAction: async () => ({ inRoom: {} })
}));

// The read goes out through `read-marks` (a plain request, not an action);
// what is pinned here is the screen deciding to send it.
vi.mock("@/lib/chat/read-marks", async (original) => ({
    ...(await original<typeof import("@/lib/chat/read-marks")>()),
    markRead: (channelId: string, messageId: string) => {
        marked.push({ channelId, messageId });
    }
}));

vi.mock("@/app/(app)/chat/meeting-actions", () => ({
    liveCallAction: async () => null
}));

vi.mock("@/app/(app)/chat/use-chat-stream", () => ({
    useChatStream: (handler: (frame: unknown, context: { owner: boolean }) => void) => {
        onFrame = handler;
    }
}));

vi.mock("@/app/(app)/account/privacy/actions", () => ({
    listBlockedAction: async () => ({ people: [] }),
    blockPersonAction: async () => ({}),
    unblockPersonAction: async () => ({})
}));
vi.mock("@/app/(app)/account/report-actions", () => ({
    reportPersonAction: async () => ({})
}));

vi.mock("@/app/(app)/chat/chat-context", () => ({
    useChat: () => ({
        blocked: new Set<string>(),
        friends: new Set<string>(),
        refresh: () => undefined,
        viewerId: "ada",
        viewerName: "Ada",
        may: { spaces: true, groups: true, attach: true, call: true, meetings: true },
        orgId: null,
        orgName: null,
        channels: [
            {
                id: "c1",
                name: "Grace",
                kind: "dm",
                spaceId: null,
                archived: false,
                unreadCount: 0,
                mayModerate: false,
                gameLinks: [],
                // A one-to-one conversation is named after who is in it, and the
                // profile panel beside it is drawn from the same list.
                others: [{ id: "grace", name: "Grace" }]
            }
        ],
        spaces: [],
        categories: [],
        activeSpaceId: null,
        setActiveSpaceId: () => undefined,
        loaded: true,
        refresh: () => undefined,
        rulesFor: () => ({
            maxAttachments: 10,
            maxAttachmentMib: 25,
            maxAttachmentBytes: 25 * 1024 * 1024,
            deleteLeavesTrace: false,
            editWindowMinutes: 0
        })
    })
}));

// The pieces around the list: each pulls in an editor, a call or a server action
// chain, and none of them is what this is about.
vi.mock("@/app/(app)/chat/composer", () => ({ Composer: () => null }));
vi.mock("@/app/(app)/chat/call-room", () => ({ CallRoom: () => null }));
vi.mock("@/app/(app)/chat/thread-panel", () => ({ ThreadPanel: () => null }));
vi.mock("@/app/(app)/chat/search-panel", () => ({ SearchPanel: () => null }));
vi.mock("@/app/(app)/chat/forward-dialog", () => ({ ForwardDialog: () => null }));
vi.mock("@/app/(app)/chat/message-list", () => ({
    MessageList: ({ messages }: { messages: readonly { id: string }[] }) => (
        <ul>
            {messages.map((entry) => (
                <li key={entry.id} id={`message-${entry.id}`}>
                    {entry.id}
                </li>
            ))}
        </ul>
    )
}));
vi.mock("@/app/(app)/chat/channel-header", () => ({ ChannelHeader: () => null }));
vi.mock("@/app/(app)/chat/members-panel", () => ({
    ChannelMembers: () => null,
    useMembersPanel: () => ({ open: false, show: () => undefined, hide: () => undefined })
}));
vi.mock("@/app/(app)/chat/call-session", () => ({
    useCallHold: () => ({
        call: null,
        session: null,
        enter: () => undefined,
        leave: () => undefined,
        withVideo: false
    })
}));

/** jsdom has neither, and the list scrolls itself on every change. */
beforeEach(() => {
    arrived = [];
    marked = [];
    onFrame = null;
    Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setAttention("visible", true);
});

/** What the browser says about this tab: whether it is shown, and focused. */
let visibility: DocumentVisibilityState = "visible";
Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility
});

function setAttention(shown: DocumentVisibilityState, focused: boolean): void {
    visibility = shown;
    vi.spyOn(document, "hasFocus").mockReturnValue(focused);
}

/** A conversation taller than the window, with the reader at its newest line. */
function atTheNewest(container: HTMLElement): HTMLElement {
    const scroller = container.querySelector<HTMLElement>(".overflow-y-auto");
    if (!scroller) throw new Error("the list did not render");
    Object.defineProperty(scroller, "scrollHeight", { value: 4000, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 800, configurable: true });
    scroller.scrollTop = 3200;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    return scroller;
}

/** Put the reader part way up a conversation that is taller than the window. */
function readingUpwards(container: HTMLElement): HTMLElement {
    const scroller = atTheNewest(container);
    scroller.scrollTop = 1000;
    return scroller;
}

describe("the way back to the newest message", () => {
    it("marks the conversation read, even though the list did not change", async () => {
        const user = userEvent.setup();
        const { container } = render(<ChannelView channelId="c1" />, { wrapper: MessagesWrapper });
        // Waited for rather than read straight after the line appears: the read
        // is announced from an effect, and an effect runs after the frame that
        // drew the line. On a loaded machine the two are far enough apart that
        // the list was on screen with the mark still to come.
        await screen.findByText("m2");
        await waitFor(() => expect(marked).toEqual([{ channelId: "c1", messageId: "m2" }]));

        // Away from the live end, and past the window in which the list insists
        // on the bottom for itself.
        const scroller = readingUpwards(container);
        vi.setSystemTime(Date.now() + 5000);
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));

        // A message lands below the fold. The window is whole, so nothing is
        // trimmed and there is no page below to fetch.
        arrived = [message("m3", "grace")];
        onFrame?.({ kind: "posted", seq: 1, channels: ["c1"] }, { owner: true });
        const jump = await screen.findByText("1 new message");

        marked = [];
        await user.click(jump);
        // Waited for rather than asserted straight away. The press schedules the
        // read; it does not perform it, and on a machine with nothing else to do
        // the effect lands before the next line while on a loaded one it does
        // not. That is why this passed here and failed in CI on the same commit.
        await waitFor(() => expect(marked).toEqual([{ channelId: "c1", messageId: "m3" }]));
    });
});

describe("reading older messages", () => {
    it("offers the way back to the present once the reader is well up the history", async () => {
        const user = userEvent.setup();
        const { container } = render(<ChannelView channelId="c1" />, { wrapper: MessagesWrapper });
        await screen.findByText("m2");
        expect(screen.queryByText("You're viewing older messages")).toBeNull();

        const scroller = readingUpwards(container);
        vi.setSystemTime(Date.now() + 5000);
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));

        const bar = await screen.findByText("You're viewing older messages");
        // A pill over the conversation, not a bar across it: full width would
        // cover the last line somebody is reading.
        const pill = bar.closest("button");
        expect(pill?.className).not.toMatch(/(^| )w-full( |$)/);
        expect(pill?.className).toContain("rounded-full");
        await user.click(bar);
        // Back at the bottom: the list is scrolled to its end and the bar goes.
        expect(scroller.scrollTop).toBe(4000);
        await waitFor(() => expect(screen.queryByText("You're viewing older messages")).toBeNull());
    });
});

describe("a conversation that grows under its reader (BUG-0002)", () => {
    /** Past the second in which a conversation that just opened insists on its end. */
    async function settled(): Promise<HTMLElement> {
        const { container } = render(<ChannelView channelId="c1" />, { wrapper: MessagesWrapper });
        await screen.findByText("m2");
        const scroller = atTheNewest(container);
        vi.setSystemTime(Date.now() + 5000);
        return scroller;
    }

    it("goes back to the newest message when a picture lands before the scroll is reported", async () => {
        const scroller = await settled();
        // Nobody touched it: two thousand pixels arrived below, and the browser
        // reports the list's own scroll only now.
        Object.defineProperty(scroller, "scrollHeight", { value: 6000, configurable: true });
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
        expect(scroller.scrollTop).toBe(6000);
        expect(screen.queryByText("You're viewing older messages")).toBeNull();
    });

    it("goes back when messages shrink and grow again between two frames", async () => {
        const scroller = await settled();
        scroller.scrollTop = 1200;
        Object.defineProperty(scroller, "scrollHeight", { value: 4100, configurable: true });
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
        expect(scroller.scrollTop).toBe(4100);
    });

    it("leaves a reader who turns the wheel where they went, even while it grows", async () => {
        const scroller = await settled();
        scroller.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -900 }));
        scroller.scrollTop = 1000;
        Object.defineProperty(scroller, "scrollHeight", { value: 4300, configurable: true });
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
        expect(scroller.scrollTop).toBe(1000);
        await screen.findByText("You're viewing older messages");
    });
});

describe("a conversation nobody is looking at", () => {
    it("is not read when it was opened in a background tab, and is once the tab is shown", async () => {
        setAttention("hidden", false);
        render(<ChannelView channelId="c1" />, { wrapper: MessagesWrapper });
        await screen.findByText("m2");
        // Long enough for the mark to have gone out if it were going to.
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(marked).toEqual([]);

        setAttention("visible", true);
        document.dispatchEvent(new Event("visibilitychange"));
        await waitFor(() => expect(marked).toEqual([{ channelId: "c1", messageId: "m2" }]));
    });

    it("leaves what arrives behind another window unread until the reader comes back", async () => {
        setAttention("visible", true);
        render(<ChannelView channelId="c1" />, { wrapper: MessagesWrapper });
        await waitFor(() => expect(marked).toEqual([{ channelId: "c1", messageId: "m2" }]));

        // Another program comes to the front; the page is still "visible".
        setAttention("visible", false);
        window.dispatchEvent(new Event("blur"));
        marked = [];
        arrived = [message("m3", "grace")];
        onFrame?.({ kind: "posted", seq: 1, channels: ["c1"] }, { owner: true });
        await screen.findByText("m3");
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(marked).toEqual([]);

        setAttention("visible", true);
        window.dispatchEvent(new Event("focus"));
        await waitFor(() => expect(marked).toEqual([{ channelId: "c1", messageId: "m3" }]));
    });
});

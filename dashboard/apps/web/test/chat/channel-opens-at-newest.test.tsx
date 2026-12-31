// @vitest-environment jsdom

/**
 * A conversation opens at the newest message and stays there (BUG-0002).
 *
 * jsdom has no layout, so the list's height and window are stubbed, its
 * `scrollTop` is clamped the way a browser clamps it, and the resize observer
 * is fired by hand.
 */

import { MessagesWrapper } from "../setup/i18n";
import { ChannelView } from "@/app/(app)/chat/channel-view";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
let olderThan: string | null = null;
let olderReads = 0;
/** Whether the rail's list of conversations has arrived. */
const rail = { loaded: true };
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
    readChannelAction: async (_channelId: string, before?: string) => {
        if (before) olderReads += 1;
        return { page: { messages: before ? [] : opened, olderThan, newerThan: null } };
    },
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
        channels: !rail.loaded ? [] : [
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
        loaded: rail.loaded,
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

/** What the list measures, changed by a test as content and window change. */
const layout = { height: 3000, client: 800 };

const isList = (element: Element) => element.classList.contains("overflow-y-auto");
const tops = new WeakMap<Element, number>();

/** Every resize observer on the page, so a test can say something changed size. */
let observers: { targets: Set<Element>; run: () => void }[] = [];

class FakeResizeObserver {
    private readonly entry: { targets: Set<Element>; run: () => void };
    constructor(callback: ResizeObserverCallback) {
        this.entry = { targets: new Set(), run: () => callback([], this as unknown as ResizeObserver) };
        observers.push(this.entry);
    }
    observe(target: Element) {
        this.entry.targets.add(target);
    }
    unobserve(target: Element) {
        this.entry.targets.delete(target);
    }
    disconnect() {
        this.entry.targets.clear();
    }
}

/** The browser reporting a new size for one element. */
function resized(target: Element): void {
    act(() => {
        for (const observer of observers) if (observer.targets.has(target)) observer.run();
    });
}

function list(container: HTMLElement): HTMLElement {
    const found = container.querySelector<HTMLElement>(".overflow-y-auto");
    if (!found) throw new Error("the list did not render");
    return found;
}

function scrolled(element: HTMLElement): void {
    act(() => {
        element.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
}

/** Past the first second of a conversation, where the old guard ended. */
function settled(): void {
    const later = Date.now() + 5000;
    vi.spyOn(Date, "now").mockReturnValue(later);
}

const bottom = () => layout.height - layout.client;

beforeEach(() => {
    arrived = [];
    marked = [];
    onFrame = null;
    olderThan = null;
    olderReads = 0;
    rail.loaded = true;
    layout.height = 3000;
    layout.client = 800;
    observers = [];
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    Element.prototype.scrollIntoView = () => undefined;
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
        configurable: true,
        get(this: HTMLElement) {
            return isList(this) ? layout.height : 0;
        }
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
        configurable: true,
        get(this: HTMLElement) {
            return isList(this) ? layout.client : 0;
        }
    });
    Object.defineProperty(HTMLElement.prototype, "scrollTop", {
        configurable: true,
        get(this: HTMLElement) {
            return tops.get(this) ?? 0;
        },
        set(this: HTMLElement, value: number) {
            const most = Math.max(0, this.scrollHeight - this.clientHeight);
            tops.set(this, Math.min(Math.max(0, value), most));
        }
    });
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const name of ["scrollHeight", "clientHeight", "scrollTop"])
        delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
});

async function openAtBottom(): Promise<HTMLElement> {
    const view = render(<ChannelView channelId="c1" />, { wrapper: MessagesWrapper });
    await screen.findByText("m2");
    const element = list(view.container);
    await waitFor(() => expect(element.scrollTop).toBe(bottom()));
    return element;
}

describe("a conversation opens at the newest message", () => {
    it("when the list is drawn after the messages were read", async () => {
        rail.loaded = false;
        const view = render(<ChannelView channelId="c1" />, { wrapper: MessagesWrapper });
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        // A slow list of conversations: it arrives after the first second.
        settled();
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        rail.loaded = true;
        view.rerender(<ChannelView channelId="c1" />);
        await screen.findByText("m2");
        expect(list(view.container).scrollTop).toBe(bottom());
    });

    it("when content grew before the list's own scroll was reported", async () => {
        const element = await openAtBottom();
        settled();
        // Back in a tab: a picture loaded while nothing was drawn, and the
        // pending scroll event is reported ahead of the resize.
        layout.height += 600;
        scrolled(element);
        resized(element.querySelector("ul")!);
        expect(element.scrollTop).toBe(bottom());
    });

    it("when the window it is read in gets shorter", async () => {
        const element = await openAtBottom();
        settled();
        // A phone's keyboard, a reply bar, a banner under the list.
        layout.client = 450;
        resized(element);
        expect(element.scrollTop).toBe(bottom());
    });

    it("and follows content that appeared after it opened", async () => {
        const element = await openAtBottom();
        settled();
        const added = document.createElement("div");
        await act(async () => {
            element.append(added);
        });
        layout.height += 200;
        resized(added);
        expect(element.scrollTop).toBe(bottom());
    });
});

describe("earlier messages", () => {
    it("are not asked for until the reader scrolls up", async () => {
        olderThan = "m1";
        layout.height = 1500;
        const element = await openAtBottom();
        settled();
        // The event of the list's own placement: already within the edge.
        scrolled(element);
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(olderReads).toBe(0);

        element.scrollTop = 100;
        scrolled(element);
        await waitFor(() => expect(olderReads).toBe(1));
    });
});

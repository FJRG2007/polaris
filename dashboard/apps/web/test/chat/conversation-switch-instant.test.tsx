// @vitest-environment jsdom

/**
 * Switching to a conversation this page has already shown.
 *
 * What is pinned: the messages it held are drawn on the very first render -
 * not after the local store answers and not after the server does - while the
 * newest page is still asked for behind them; a conversation never shown draws
 * the skeleton instead; one behind the chat lock is never drawn from memory;
 * and the memory holds a bounded number of conversations.
 */

import { MessagesWrapper } from "../setup/i18n";
import { ChannelView } from "@/app/(app)/chat/channel-view";
import * as chatCache from "@/lib/chat/offline/chat-cache";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function message(id: string, channelId: string) {
    return {
        id,
        channelId,
        authorId: "grace",
        authorName: "Grace",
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
        mine: false,
        preview: null,
        previewPending: false,
        receipt: null,
        createdAt: new Date(1_700_000_000_000).toISOString()
    };
}

const dm = {
    id: "c2",
    name: "Grace",
    kind: "dm",
    spaceId: null,
    archived: false,
    locked: false,
    unreadCount: 0,
    mayModerate: false,
    gameLinks: [],
    others: [{ id: "grace", name: "Grace" }]
};

let channels: (typeof dm)[] = [];
const loaded = true;
const refresh = () => undefined;
/** The newest page, asked for and never answered: the network is slow. */
const asked: string[] = [];
/** Every time the message area was drawn as a skeleton. */
let skeletons = 0;

vi.mock("@/app/(app)/chat/messages-skeleton", () => ({
    MessagesSkeleton: () => {
        skeletons += 1;
        return <p>loading</p>;
    },
    ConversationSkeleton: () => null
}));

vi.mock("@/app/(app)/chat/message-reads", () => ({
    readNewestPage: (channelId: string) => {
        asked.push(channelId);
        return new Promise(() => undefined);
    },
    readOlderPage: () => new Promise(() => undefined),
    readSincePage: () => new Promise(() => undefined)
}));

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
    listScheduledAction: async () => ({ scheduled: [] }),
    readSinceAction: async () => ({ page: { messages: [] } }),
    markReadAction: async () => ({}),
    markChannelsReadAction: async () => ({}),
    receiptsAction: async () => ({ receipts: {} }),
    readThreadAction: async () => ({ messages: [] }),
    profileAction: async () => ({}),
    voicePresenceAction: async () => ({ inRoom: {} })
}));

vi.mock("@/app/(app)/chat/meeting-actions", () => ({
    liveCallAction: async () => null
}));

vi.mock("@/app/(app)/chat/use-chat-stream", () => ({
    useChatStream: () => undefined
}));

vi.mock("@/app/(app)/account/privacy/actions", () => ({
    listBlockedAction: async () => ({ people: [] }),
    blockPersonAction: async () => ({}),
    unblockPersonAction: async () => ({})
}));
vi.mock("@/app/(app)/account/report-actions", () => ({ reportPersonAction: async () => ({}) }));

vi.mock("@/app/(app)/chat/chat-context", () => ({
    useChat: () => ({
        blocked: new Set<string>(),
        friends: new Set<string>(),
        viewerId: "ada",
        viewerName: "Ada",
        may: { spaces: true, groups: true, attach: true, call: true, meetings: true },
        orgId: null,
        orgName: null,
        channels,
        spaces: [],
        categories: [],
        activeSpaceId: null,
        setActiveSpaceId: () => undefined,
        loaded,
        refresh,
        rulesFor: () => ({
            maxAttachments: 10,
            maxAttachmentMib: 25,
            maxAttachmentBytes: 25 * 1024 * 1024,
            deleteLeavesTrace: false,
            editWindowMinutes: 0
        })
    })
}));

vi.mock("@/app/(app)/chat/composer", () => ({ Composer: () => null }));
vi.mock("@/app/(app)/chat/call-room", () => ({ CallRoom: () => null }));
vi.mock("@/app/(app)/chat/thread-panel", () => ({ ThreadPanel: () => null }));
vi.mock("@/app/(app)/chat/search-panel", () => ({ SearchPanel: () => null }));
vi.mock("@/app/(app)/chat/forward-dialog", () => ({ ForwardDialog: () => null }));
vi.mock("@/app/(app)/chat/message-list", () => ({
    MessageList: ({ messages }: { messages: readonly { id: string }[] }) => (
        <ul>
            {messages.map((entry) => (
                <li key={entry.id}>{entry.id}</li>
            ))}
        </ul>
    )
}));
vi.mock("@/app/(app)/chat/channel-header", () => ({
    ChannelHeader: ({ channel }: { channel: { name: string } }) => <h1>{channel.name}</h1>
}));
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

beforeEach(() => {
    channels = [dm];
    asked.length = 0;
    skeletons = 0;
    Element.prototype.scrollIntoView = () => undefined;
    // Nothing on the wire answers here; a fetch would only be a stray one.
    vi.stubGlobal("fetch", () => new Promise(() => undefined));
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    for (const id of ["c2", "c3"]) chatCache.forgetCachedMessages(id);
});

describe("switching to a conversation already seen on this page", () => {
    it("draws its messages on the first render, before any answer", () => {
        chatCache.writeCachedMessages("c2", [message("m1", "c2"), message("m2", "c2")]);
        render(<ChannelView channelId="c2" />, { wrapper: MessagesWrapper });
        // Synchronously: no await, no waitFor - the network never answers.
        expect(screen.getByText("m1")).toBeTruthy();
        expect(screen.getByText("m2")).toBeTruthy();
        // Not even one frame of skeleton in front of them.
        expect(skeletons).toBe(0);
        // And the newest page is still asked for behind it.
        expect(asked).toEqual(["c2"]);
    });

    it("draws the skeleton for one never shown, and asks for it", () => {
        channels = [{ ...dm, id: "c3" }];
        render(<ChannelView channelId="c3" />, { wrapper: MessagesWrapper });
        expect(screen.queryByText("m1")).toBeNull();
        expect(skeletons).toBeGreaterThan(0);
        expect(asked).toEqual(["c3"]);
    });

    it("never draws one behind the chat lock from memory", () => {
        chatCache.writeCachedMessages("c2", [message("m1", "c2")]);
        channels = [{ ...dm, locked: true }];
        render(<ChannelView channelId="c2" />, { wrapper: MessagesWrapper });
        expect(screen.queryByText("m1")).toBeNull();
    });
});

describe("the page's memory of conversations", () => {
    it("is bounded, letting go of the least recently shown first", () => {
        const ids = Array.from({ length: chatCache.REMEMBERED_CHANNELS + 1 }, (_, at) => `x${at}`);
        for (const id of ids) chatCache.writeCachedMessages(id, [message(`m-${id}`, id)]);
        expect(chatCache.cachedMessagesNow("x0")).toBeNull();
        expect(chatCache.cachedMessagesNow(`x${chatCache.REMEMBERED_CHANNELS}`)).toHaveLength(1);
        for (const id of ids) chatCache.forgetCachedMessages(id);
    });

    it("forgets a conversation when it is told to", () => {
        chatCache.writeCachedMessages("c2", [message("m1", "c2")]);
        chatCache.forgetCachedMessages("c2");
        expect(chatCache.cachedMessagesNow("c2")).toBeNull();
    });
});

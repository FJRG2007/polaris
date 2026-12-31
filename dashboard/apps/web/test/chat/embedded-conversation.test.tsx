// @vitest-environment jsdom

/**
 * The conversation drawn inside another screen, such as a game match's chat:
 * the same view and box, without the header, and saying what was sent from it.
 */

import { MessagesWrapper } from "../setup/i18n";
import { ChannelView } from "@/app/(app)/chat/channel-view";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The conversation, as the channel is drawn. */
const opened = [
    {
        id: "m1",
        channelId: "c1",
        authorId: "grace",
        authorName: "Grace",
        authorAvatar: null,
        body: "message m1",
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
    }
];

const dm = {
    id: "c1",
    name: "Grace",
    kind: "dm",
    spaceId: null,
    archived: false,
    unreadCount: 0,
    mayModerate: false,
    gameLinks: [],
    others: [{ id: "grace", name: "Grace" }]
};

/** What the chat context has, which is nothing until the list lands. */
let channels: (typeof dm)[] = [];
let loaded = false;

// The pages are read through a route now; here they answer from the actions' mock.
vi.mock("@/app/(app)/chat/message-reads", async () => {
    const actions = await import("@/app/(app)/chat/actions");
    const read = actions as unknown as {
        readChannelAction: (
            channelId: string,
            before?: string,
            proof?: string | null
        ) => Promise<unknown>;
        readSinceAction: (
            channelId: string,
            after: string | null,
            proof?: string | null
        ) => Promise<unknown>;
    };
    return {
        readNewestPage: (channelId: string, proof?: string | null) =>
            read.readChannelAction(channelId, undefined, proof),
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
    listScheduledAction: async () => ({ scheduled: [] }),
    readChannelAction: async () => ({
        page: { messages: opened, olderThan: null, newerThan: null }
    }),
    readSinceAction: async () => ({ page: { messages: [] } }),
    markReadAction: async () => ({}),
    markChannelsReadAction: async () => ({}),
    receiptsAction: async () => ({ receipts: {} }),
    readThreadAction: async () => ({ messages: [] }),
    profileAction: async () => ({}),
    voicePresenceAction: async () => ({ inRoom: {} })
}));

vi.mock("@/app/(app)/chat/meeting-actions", () => ({ liveCallAction: async () => null }));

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

vi.mock("@/app/(app)/chat/composer", () => ({
    Composer: ({ onSend }: { onSend: (body: string) => Promise<unknown> }) => (
        <button type="button" onClick={() => void onSend("good move")}>
            say
        </button>
    )
}));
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
vi.mock("@/app/(app)/chat/channel-header", () => ({ ChannelHeader: () => <div>header</div> }));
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
    loaded = true;
    Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
    cleanup();
});

describe("a conversation embedded in another screen", () => {
    it("draws the messages and the box, without the header", async () => {
        const onSent = vi.fn();
        render(<ChannelView channelId="c1" embedded onSent={onSent} />, {
            wrapper: MessagesWrapper
        });
        expect(await screen.findByText("m1")).toBeTruthy();
        expect(screen.queryByText("header")).toBeNull();
        await act(async () => {
            fireEvent.click(screen.getByText("say"));
        });
        expect(onSent).toHaveBeenCalledWith("good move");
    });
});

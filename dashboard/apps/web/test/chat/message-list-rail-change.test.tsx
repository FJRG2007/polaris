// @vitest-environment jsdom

/**
 * What a change to the conversation list costs the open conversation.
 *
 * The list of conversations changes on nearly every frame the stream carries:
 * a message anywhere moves a row, a read takes a count down. The open
 * conversation draws none of that, yet every line of it used to read the whole
 * chat state for itself - the name's menu, the face, the cards under a message -
 * so each of those frames redrew every name of a two-hundred-line conversation
 * on the phone that could least afford it (BUG-0235). Only the list itself may
 * read it now.
 *
 * Counted through `useChat`, which is mocked over a real context so the value
 * can change the way the provider changes it.
 */

import { createContext, useContext } from "react";
import { cleanup, render } from "@testing-library/react";
import { MessageList } from "@/app/(app)/chat/message-list";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const counts = vi.hoisted(() => ({ reads: 0, rows: 0 }));
const State = vi.hoisted(() => ({ context: null as unknown }));

vi.mock("@/app/(app)/chat/swipe-reply", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/(app)/chat/swipe-reply")>();
    return {
        ...actual,
        useSwipeReply: (onReply: (() => void) | undefined) => {
            counts.rows += 1;
            return actual.useSwipeReply(onReply);
        }
    };
});

vi.mock("@/app/(app)/chat/chat-context", () => ({
    useChat: () => {
        counts.reads += 1;
        // eslint-disable-next-line react-hooks/rules-of-hooks -- a hook, called from a hook
        return useContext(State.context as React.Context<unknown>);
    }
}));

vi.mock("@/app/(app)/chat/preference-actions", () => ({
    chatPreferencesAction: () => new Promise(() => undefined),
    setCaptionPositionAction: async () => ({ error: "unused" })
}));
vi.mock("@/app/(app)/chat/actions", () => ({
    saveMediaAction: async () => ({}),
    unsaveMediaAction: async () => ({}),
    linkPreviewAction: async () => ({}),
    openDirectAction: async () => ({ id: "d1" })
}));
vi.mock("@/app/(app)/account/privacy/actions", () => ({
    listBlockedAction: async () => ({ people: [] }),
    blockPersonAction: async () => ({}),
    unblockPersonAction: async () => ({})
}));
vi.mock("@/app/(app)/account/report-actions", () => ({
    reportPersonAction: async () => ({})
}));
vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: () => undefined, refresh: () => undefined })
}));

const Chat = createContext<unknown>(null);
State.context = Chat;

function room(id: string, lastAt: string) {
    return {
        id,
        spaceId: null,
        categoryId: null,
        kind: "group",
        name: id,
        archived: false,
        ownerId: null,
        mayModerate: false,
        others: [],
        unread: 0,
        lastMessageAt: lastAt
    };
}

const BLOCKED = new Set<string>();
const FRIENDS = new Set<string>();
const REFRESH = () => undefined;
const SPACES: never[] = [];

/** The chat state as the provider hands it out: one memoized value per change. */
function chatState(otherLastAt: string) {
    return {
        viewerId: "ada",
        blocked: BLOCKED,
        friends: FRIENDS,
        spaces: SPACES,
        refresh: REFRESH,
        channels: [room("c1", "2023-11-14T00:00:00.000Z"), room("c2", otherLastAt)]
    };
}

function message(index: number) {
    return {
        id: `m${index}`,
        channelId: "c1",
        // Alternating, so half the lines are somebody else's - the ones with a
        // name that opens a menu.
        authorId: index % 2 === 0 ? "grace" : "ada",
        authorName: index % 2 === 0 ? "grace" : "ada",
        kind: "text" as const,
        body: `message ${index}`,
        parentId: null,
        replyCount: 0,
        lastReplyAt: null,
        edited: false,
        deleted: false,
        reactions: [],
        attachments: [],
        quote: null,
        starred: false,
        references: [],
        forwardable: true,
        link: null,
        preview: null,
        previewPending: false,
        receipt: null,
        createdAt: new Date(1_700_000_000_000 + index * 60_000).toISOString()
    };
}

/** The most a conversation holds on screen (`MAX_WINDOW` in channel-view). */
const ROWS = 200;
const MESSAGES = Array.from({ length: ROWS }, (_, index) => message(index));
const NOOP = () => undefined;
const ASYNC_NOOP = async () => undefined;
const PINNED = new Set<string>();

function screen(state: unknown) {
    return (
        <Chat.Provider value={state}>
            <MessageList
                messages={MESSAGES}
                viewerId="ada"
                canPost
                canModerate={false}
                pinnedIds={PINNED}
                onReact={ASYNC_NOOP}
                onStar={ASYNC_NOOP}
                onReply={NOOP}
                onReplyPrivately={NOOP}
                onForward={NOOP}
                onEdit={NOOP}
                onDelete={NOOP}
                onMarkUnread={ASYNC_NOOP}
                onMention={NOOP}
                onOpenThread={NOOP}
                threadAllowed={() => true}
                onJumpTo={NOOP}
            />
        </Chat.Provider>
    );
}

beforeEach(() => {
    counts.reads = 0;
    counts.rows = 0;
});
afterEach(cleanup);

describe("a conversation list change seen from the open conversation", () => {
    it("is read by the list once, and by no line of it", () => {
        const view = render(screen(chatState("2023-11-14T00:00:00.000Z")));
        counts.reads = 0;
        counts.rows = 0;
        // Ten frames from another conversation: its row moves, nothing here does.
        const started = performance.now();
        for (let frame = 1; frame <= 10; frame += 1) {
            view.rerender(screen(chatState(new Date(1_700_000_000_000 + frame).toISOString())));
        }
        const spent = performance.now() - started;
        console.info(`rail change x10: ${counts.reads} chat reads, ${counts.rows} rows, ${spent.toFixed(1)} ms`);
        expect(counts.rows).toBe(0);
        expect(counts.reads).toBe(10);
    });
});

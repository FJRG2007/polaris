// @vitest-environment jsdom

/**
 * What a change to the conversation list costs the list itself (BUG-0239).
 *
 * On a phone the rail stays mounted, hidden, behind the open conversation, and
 * every frame the stream carries changes it. Each row read the chat state for
 * itself and none was memoized, so every row was drawn again on every frame.
 * Now a row is drawn again only when its own conversation changed.
 *
 * Counted through `usePresence`, which a row calls once per render.
 */

import { webCatalogs } from "../../messages";
import { I18nProvider } from "@/components/i18n/i18n-provider";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/(app)/chat/direct-bulk-actions", () => ({}));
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
    listInvitesAction: async () => ({ invites: [] }),
    conversationsElsewhereAction: async () => ({ count: 0, conversations: [] })
}));

const counts = vi.hoisted(() => ({ presence: 0 }));
const State = vi.hoisted(() => ({ context: null as unknown }));
vi.mock("@/app/(app)/chat/chat-context", async () => {
    const { useContext } = await import("react");
    return { useChat: () => useContext(State.context as React.Context<unknown>) };
});
vi.mock("@/components/presence-store", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/components/presence-store")>();
    return {
        ...actual,
        usePresence: (id: string | null | undefined) => {
            counts.presence += 1;
            return actual.usePresence(id);
        }
    };
});

const { createContext } = await import("react");
const Chat = createContext<unknown>(null);
State.context = Chat;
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

/** One catalog for every render, as the app's provider holds one. */
const MESSAGES = webCatalogs.pick("en-US", webCatalogs.namespaces);
const ROWS = 60;
const SPACES: never[] = [];
const NONE = new Set<string>();
const NOOP = () => undefined;
const CHANGE = async () => null;

function state(channels: readonly unknown[]) {
    return {
        viewerId: "ada",
        viewerName: "Ada",
        may: { spaces: true, groups: true, attach: true, call: false, meetings: false },
        channels,
        spaces: SPACES,
        categories: SPACES,
        activeSpaceId: null,
        setActiveSpaceId: NOOP,
        refresh: NOOP,
        refreshChannels: NOOP,
        change: CHANGE,
        loaded: true,
        kept: false,
        loadFailed: false,
        blocked: NONE,
        friends: NONE,
        rulesFor: () => ({}),
        directThreads: false,
        callsOff: null,
        callsOutside: null
    };
}

const rows = Array.from({ length: ROWS }, (_, index) =>
    conversation(`dm-${index}`, "dm", `Person ${index}`, [{ id: `p${index}`, name: `Person ${index}` }], {
        ...last(`p${index}`, `hello ${index}`, { delivered: true, read: true })
    })
);

function rail(channels: readonly unknown[]) {
    return (
        <I18nProvider locale="en-US" messages={MESSAGES}>
            <Chat.Provider value={state(channels)}>
                <ChatSidebar />
            </Chat.Provider>
        </I18nProvider>
    );
}

beforeEach(() => {
    counts.presence = 0;
    vi.stubGlobal("ResizeObserver", class {
        observe() {}
        disconnect() {}
        unobserve() {}
    });
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("a change to the conversation list", () => {
    it("draws again only the row whose conversation changed", () => {
        const view = render(rail(rows));
        const perRow = counts.presence / ROWS;
        expect(perRow).toBeGreaterThan(0);
        counts.presence = 0;
        // A message lands in one conversation: its row is a new object, every
        // other row is the one already drawn (`keptRows`).
        const moved = rows.map((row, index) =>
            index === 7 ? { ...row, unread: 1, last: last("p7", "news", { delivered: true, read: true }) } : row
        );
        for (let frame = 0; frame < 10; frame += 1) view.rerender(rail(frame % 2 ? rows : moved));
        console.info(`rail x10: ${counts.presence} row presence reads (${perRow} per row drawn)`);
        expect(counts.presence).toBeLessThanOrEqual(perRow * 10);
    });
});

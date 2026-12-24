// @vitest-environment jsdom

/**
 * A shared recap in a conversation: the card says who shared it, holds the
 * picture that came with the message, and leads each reader to their own year.
 */

import messages from "../../messages/en-US/chat.json";
import { rewritable } from "@/app/(app)/chat/rewritable";
import { I18nProvider } from "@/components/i18n/i18n-provider";
import { MessageList } from "@/app/(app)/chat/message-list";
import { afterEach, describe, expect, it, vi } from "vitest";
import { yearRecapIn, yearRecapMark } from "@/lib/chat/year-recap-card";
import { cleanup, render, screen } from "@testing-library/react";

const recapOpenableAction = vi.fn(async (year: number) => year === 2026);
vi.mock("@/app/(app)/year/actions", () => ({ recapOpenableAction }));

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

vi.mock("@/app/(app)/chat/chat-context", () => ({
    useChat: () => ({
        blocked: new Set<string>(),
        friends: new Set<string>(),
        channels: [
            {
                id: "c1",
                spaceId: null,
                categoryId: null,
                kind: "group",
                name: "A room",
                archived: false,
                ownerId: null,
                others: []
            }
        ],
        spaces: [],
        refresh: () => undefined
    })
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: () => undefined, refresh: () => undefined, prefetch: () => {} })
}));

const message = {
    id: "m1",
    channelId: "c1",
    authorId: "grace",
    authorName: "grace",
    kind: "text" as const,
    body: "[My Polaris 2026](polaris-year-recap:2026)",
    parentId: null,
    replyCount: 0,
    lastReplyAt: null,
    edited: false,
    deleted: false,
    reactions: [],
    attachments: [
        {
            id: "f1",
            name: "beach.png",
            size: 1000,
            contentType: "image/png",
            inline: true,
            durationMs: null,
            waveform: null,
            hasPoster: false,
            width: 400,
            height: 300,
            thumbhash: null,
            spoiler: false,
            borrowed: false
        }
    ],
    quote: null,
    starred: false,
    references: [],
    forwardable: true,
    link: null,
    preview: null,
    previewPending: false,
    receipt: null,
    createdAt: new Date(1_700_000_000_000).toISOString()
};

function list(viewerId: string, changes: Partial<typeof message> & { sealedForwarded?: boolean } = {}) {
    return (
        <I18nProvider locale="en-US" messages={{ chat: messages }}>
            <MessageList
                messages={[{ ...message, ...changes }]}
                viewerId={viewerId}
                canPost
                canModerate={false}
                pinnedIds={new Set<string>()}
                onReact={async () => undefined}
                onStar={async () => undefined}
                onReply={() => undefined}
                onReplyPrivately={() => undefined}
                onForward={() => undefined}
                onEdit={() => undefined}
                onDelete={() => undefined}
                onMarkUnread={async () => undefined}
                onMention={() => undefined}
                onOpenThread={() => undefined}
                threadAllowed={() => true}
                onJumpTo={() => undefined}
            />
        </I18nProvider>
    );
}

afterEach(cleanup);

describe("a shared recap", () => {
    it("is drawn as a card with the sharer, the picture and the reader's own year", async () => {
        const { container } = render(list("ada"));
        expect(screen.getByText("grace shared their Polaris 2026")).toBeTruthy();
        expect(container.querySelector('[data-attachment="f1"]')).not.toBeNull();
        // The words that carry it are never drawn as words.
        expect(screen.queryByText("My Polaris 2026")).toBeNull();
        const see = await screen.findByRole("link", { name: "See your 2026" });
        expect(see.getAttribute("href")).toBe("/year?year=2026");
    });

    it("speaks to the sharer as themselves, and names nobody on a forwarded copy", () => {
        render(list("grace"));
        expect(screen.getByText("You shared your Polaris 2026")).toBeTruthy();
        cleanup();
        render(list("ada", { sealedForwarded: true }));
        expect(screen.getByText("A Polaris 2026 recap")).toBeTruthy();
    });

    it("says why instead of offering a year the reader does not have", async () => {
        render(list("ada", { body: yearRecapMark(2027, "My Polaris 2027") }));
        expect(await screen.findByText("Your 2027 recap is not available.")).toBeTruthy();
        expect(screen.queryByRole("link", { name: "See your 2027" })).toBeNull();
    });
});

describe("the recap mark", () => {
    it("reads back the year it was made for, and nothing from other words", () => {
        expect(yearRecapIn(yearRecapMark(2026, "My [best] (year)"))).toBe(2026);
        expect(yearRecapIn("see [this](polaris-year-recap:2026)")).toBeNull();
        expect(yearRecapIn("[x](polaris-year-recap:1999)")).toBeNull();
        expect(yearRecapIn("[x](https://example.com/2026)")).toBeNull();
        expect(yearRecapIn("")).toBeNull();
    });

    it("is never rewritten as text", () => {
        expect(rewritable({ kind: "text", body: yearRecapMark(2026, "x"), sealed: false })).toBe(false);
    });
});

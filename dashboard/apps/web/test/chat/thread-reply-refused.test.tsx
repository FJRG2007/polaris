// @vitest-environment jsdom

/**
 * A reply in a thread that the server refuses is said, never passed over as
 * sent - a sealed refusal answers an empty sentence, which used to read as no
 * refusal at all. And in a sealed conversation the reply box offers neither
 * pictures the server would store in the clear nor Polar.
 */

import { MessagesWrapper } from "../setup/i18n";
import type { ReactNode } from "react";
import { DEFAULT_CHAT_RULES } from "@polaris/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ChatMessageView } from "@/lib/chat/messages";

type ComposerProps = Record<string, unknown> & { onSend: (body: string, files: File[]) => Promise<unknown> };
const box = vi.hoisted(() => ({ props: null as null | ComposerProps }));
const outbox = vi.hoisted(() => ({ answer: { error: "" } as { id?: string; error?: string } }));

vi.mock("@/app/(app)/chat/composer", () => ({
    Composer: (props: ComposerProps) => {
        box.props = props;
        return null;
    }
}));
vi.mock("@/app/(app)/chat/message-list", () => ({ MessageList: () => null }));
vi.mock("@/app/(app)/chat/use-chat-stream", () => ({ useChatStream: () => undefined }));
vi.mock("@/app/(app)/chat/chat-context", () => ({ useChat: () => ({ may: { attach: true }, viewerName: "Me" }) }));
vi.mock("@/app/(app)/chat/person-card", () => ({ PersonCardProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/app/(app)/chat/polar-draft", () => ({ usePolarDrafts: () => ({ rows: [], onFrame: () => undefined }) }));
vi.mock("@/app/(app)/chat/space-emoji", () => ({ useComposerEmoji: () => null }));
vi.mock("@/app/(app)/chat/use-chat-pane", () => ({
    useChatPane: () => ({ drawn: 320, ceiling: 640, measure: () => undefined, resize: () => undefined, reset: () => undefined })
}));
vi.mock("@/app/(app)/chat/delete-message", () => ({ useMessageDelete: () => ({ request: () => undefined, dialog: null }) }));
vi.mock("@/app/(app)/chat/vanish-controls", () => ({ useDropExpired: () => undefined }));
vi.mock("@/app/(app)/chat/outgoing", () => ({ useOutgoing: () => [] }));
vi.mock("@/app/(app)/chat/lock-session", () => ({ unlockProofFor: () => null }));
vi.mock("@/app/(app)/chat/chat-signals", () => ({ sendTyping: () => undefined }));
vi.mock("@/app/(app)/chat/send-poll", () => ({ sendPoll: async () => ({}) }));
vi.mock("@/app/(app)/chat/send-with-files", () => ({ sendWithFiles: async () => "sent", notUploadedSaid: () => "" }));
vi.mock("@/app/(app)/chat/actions", () => ({
    readThreadAction: async () => ({ messages: [] }),
    sendMediaAction: async () => ({ id: "m" })
}));
vi.mock("@/app/(app)/chat/outbox", () => ({
    sendNow: async () => outbox.answer,
    useChatChanges: () => [],
    changeMessage: async () => null
}));

const { ThreadPanel } = await import("@/app/(app)/chat/thread-panel");

const ROOT = { id: "root", channelId: "c1", authorId: "a", body: "hi" } as unknown as ChatMessageView;

function panel(extra: Partial<React.ComponentProps<typeof ThreadPanel>> = {}) {
    return render(
        <ThreadPanel
            root={ROOT}
            rules={DEFAULT_CHAT_RULES}
            viewerId="me"
            canPost
            canModerate={false}
            onClose={() => undefined}
            onChanged={() => undefined}
            {...extra}
        />,
        { wrapper: MessagesWrapper }
    );
}

afterEach(() => {
    cleanup();
    box.props = null;
});

describe("a reply in a thread", () => {
    it("says a sealed refusal (an empty sentence) as not sent", async () => {
        outbox.answer = { error: "" };
        panel();
        await act(async () => {
            await box.props!.onSend("secret", []);
        });
        expect(screen.getByRole("alert").textContent).toBe("That could not be sent");
    });

    it("says the server's own refusal", async () => {
        outbox.answer = { error: "You cannot post here." };
        panel();
        await act(async () => {
            await box.props!.onSend("hello", []);
        });
        expect(screen.getByRole("alert").textContent).toBe("You cannot post here.");
    });

    it("says nothing when it went", async () => {
        outbox.answer = { id: "m2" };
        panel();
        await act(async () => {
            await box.props!.onSend("hello", []);
        });
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("offers no pictures from the picker and no Polar in a sealed conversation", () => {
        panel({ sealed: true, appsOff: "Off here." });
        expect(box.props!.onMedia).toBeUndefined();
        expect(box.props!.appsOff).toBe("Off here.");
        expect(box.props!.sealed).toBe(true);
    });

    it("offers pictures where nothing seals", () => {
        panel();
        expect(typeof box.props!.onMedia).toBe("function");
    });
});

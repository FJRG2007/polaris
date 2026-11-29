// @vitest-environment jsdom

/**
 * The composer where Polar and app commands are off - a sealed chat, or one
 * with advanced chat privacy (BUG-0079): a message that asks them is not sent
 * and the reason is shown, the same rule the server refuses by
 * (`lib/chat/apps-off.ts`). Anything else sends as always.
 */

import { MessagesWrapper } from "../../setup/i18n";
import { DEFAULT_CHAT_RULES } from "@polaris/core";
import userEvent from "@testing-library/user-event";
import { Composer } from "@/app/(app)/chat/composer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { channelDraftKey, keepDraft } from "@/app/(app)/chat/drafts";

vi.mock("@/app/(app)/mention-actions", () => ({
    searchMentionsAction: async () => ({ results: [] }),
    resolveReferencesAction: async () => ({ labels: {} })
}));
vi.mock("@/app/(app)/chat/actions", () => ({
    typingAction: async () => undefined
}));

// jsdom does no layout; ProseMirror asks for coordinates anyway.
if (!document.elementFromPoint) document.elementFromPoint = () => null;
if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
if (!Range.prototype.getBoundingClientRect)
    Range.prototype.getBoundingClientRect = () =>
        ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }) as DOMRect;

/** Node's own `localStorage` shadows the page's and is off without a file. */
const stored = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => void stored.set(key, value),
        removeItem: (key: string) => void stored.delete(key),
        clear: () => stored.clear()
    }
});

const KEY = channelDraftKey("c1");
const REASON = "Advanced chat privacy is on here, so Polar and app commands are off";

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

function chatBox(onSend: () => void, appsOff: string | undefined = REASON) {
    return render(
        <Composer channelId="c1" draftKey={KEY} rules={DEFAULT_CHAT_RULES} disabled={false} placeholder="Message" onSend={onSend} appsOff={appsOff} />,
        { wrapper: MessagesWrapper }
    );
}

/** What the editor is showing, once it has mounted. */
async function boxText(container: HTMLElement): Promise<string> {
    return waitFor(() => {
        const surface = container.querySelector<HTMLElement>(".ProseMirror");
        if (!surface) throw new Error("the editor did not mount");
        return surface.textContent ?? "";
    });
}

describe("a conversation where Polar and app commands are off", () => {
    for (const draft of ["/polar what changed?", "/task Buy milk", "@polar what changed?"]) {
        it(`does not send ${draft}, and says why`, async () => {
            keepDraft(KEY, draft);
            const onSend = vi.fn();
            const user = userEvent.setup();
            const { container } = chatBox(onSend);
            await waitFor(async () => expect(await boxText(container)).toContain(draft.slice(1)));
            await user.click(screen.getByRole("button", { name: "Send" }));
            expect(await screen.findByText(REASON)).toBeDefined();
            expect(onSend).not.toHaveBeenCalled();
        });
    }

    it("sends an ordinary message", async () => {
        keepDraft(KEY, "see you later");
        const onSend = vi.fn();
        const user = userEvent.setup();
        const { container } = chatBox(onSend);
        await waitFor(async () => expect(await boxText(container)).toContain("see you later"));
        await user.click(screen.getByRole("button", { name: "Send" }));
        await waitFor(() => expect(onSend).toHaveBeenCalled());
    });
});

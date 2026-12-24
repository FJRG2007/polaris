// @vitest-environment jsdom

/**
 * The composer in an end-to-end encrypted conversation sends none of the
 * draft to the server in words: an outgoing translation is asked on this
 * device only, and Polar's Improve - which rewrites the draft on the server -
 * is not offered where apps are off.
 */

import { MessagesWrapper } from "../setup/i18n";
import { DEFAULT_CHAT_RULES } from "@polaris/core";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TextTranslator } from "@/components/text-translation/provider";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const translator: { current: TextTranslator | null } = { current: null };
const sealing = vi.hoisted(() => ({ answer: false as boolean | "throws" }));

vi.mock("@/components/text-translation/provider", () => ({
    useTextTranslator: () => translator.current
}));
vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({
    sealsSendsIn: async () => {
        if (sealing.answer === "throws") throw new Error("unknown");
        return sealing.answer;
    }
}));
vi.mock("@/components/polar/improve-button", () => ({
    ImproveButton: () => <button type="button" data-testid="improve" />
}));
vi.mock("@/app/(app)/mention-actions", () => ({
    searchMentionsAction: async () => ({ results: [] }),
    resolveReferencesAction: async () => ({ labels: {} })
}));
vi.mock("@/app/(app)/chat/actions", () => ({
    typingAction: async () => undefined
}));

import { Composer } from "@/app/(app)/chat/composer";
import { PolarAllowedContext } from "@/components/polar/polar-allowed";

if (!document.elementFromPoint) document.elementFromPoint = () => null;
if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
if (!Range.prototype.getBoundingClientRect)
    Range.prototype.getBoundingClientRect = () =>
        ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }) as DOMRect;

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

function fakeTranslator() {
    const translate = vi.fn(async () => ({ kind: "translated" as const, text: "Guten Morgen", detected: "en" }));
    translator.current = { target: "en", preferred: "en", choose: () => {}, translate, openHref: () => "/translate" };
    return translate;
}

function Polar({ children }: { children: ReactNode }) {
    return (
        <MessagesWrapper>
            <PolarAllowedContext.Provider value>{children}</PolarAllowedContext.Provider>
        </MessagesWrapper>
    );
}

function box(extra: Partial<React.ComponentProps<typeof Composer>> = {}) {
    return render(
        <Composer
            channelId="c1"
            rules={DEFAULT_CHAT_RULES}
            disabled={false}
            placeholder="Message"
            onSend={() => undefined}
            {...extra}
        />,
        { wrapper: Polar }
    );
}

async function typeAndSend(container: HTMLElement, words: string) {
    const user = userEvent.setup();
    const surface = await waitFor(() => {
        const found = container.querySelector<HTMLElement>(".ProseMirror");
        if (!found) throw new Error("the editor did not mount");
        return found;
    });
    await user.click(surface);
    await user.keyboard(words);
    await user.click(screen.getByRole("button", { name: "Send" }));
}

beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem("polaris.chat.dictation-hint", "1");
    sealing.answer = false;
    translator.current = null;
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe("outgoing translation in a sealed conversation", () => {
    it("is asked on this device only when the caller says it seals", async () => {
        const translate = fakeTranslator();
        const { container } = box({ translateOutgoing: "de", sealed: true });
        await typeAndSend(container, "Good morning");
        await screen.findByTestId("outgoing-translation");
        expect(translate).toHaveBeenCalledWith("Good morning", "de", { deviceOnly: true });
    });

    it("is asked on this device only when the conversation seals by the time it is sent", async () => {
        sealing.answer = true;
        const translate = fakeTranslator();
        const { container } = box({ translateOutgoing: "de" });
        await typeAndSend(container, "Good morning");
        await screen.findByTestId("outgoing-translation");
        expect(translate).toHaveBeenCalledWith("Good morning", "de", { deviceOnly: true });
    });

    it("counts not knowing whether it seals as sealed", async () => {
        sealing.answer = "throws";
        const translate = fakeTranslator();
        const { container } = box({ translateOutgoing: "de" });
        await typeAndSend(container, "Good morning");
        await screen.findByTestId("outgoing-translation");
        expect(translate).toHaveBeenCalledWith("Good morning", "de", { deviceOnly: true });
    });

    it("may use the server where nothing seals", async () => {
        const translate = fakeTranslator();
        const { container } = box({ translateOutgoing: "de" });
        await typeAndSend(container, "Good morning");
        await screen.findByTestId("outgoing-translation");
        expect(translate).toHaveBeenCalledWith("Good morning", "de", { deviceOnly: false });
    });
});

describe("Improve", () => {
    it("is offered where Polar is allowed and apps are on", () => {
        box();
        expect(screen.queryAllByTestId("improve").length).toBeGreaterThan(0);
    });

    it("is not offered where apps are off (a sealed conversation)", () => {
        box({ appsOff: "Polar and app commands are off in an encrypted conversation." });
        expect(screen.queryByTestId("improve")).toBeNull();
    });
});

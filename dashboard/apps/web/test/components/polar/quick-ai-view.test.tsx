// @vitest-environment jsdom

/**
 * A provider's content refusal is the question's to fix, not the key's: Quick
 * AI offers the provider settings for it, the way it already did for a bad
 * key or an exhausted credit - never the dead-end "try again".
 */

import { MessagesWrapper } from "../../setup/i18n";
import userEvent from "@testing-library/user-event";
import type { QuickAskError } from "@/lib/polar/quick-ask";
import { cleanup, render, screen } from "@testing-library/react";
import { QuickAiView, type QuickAi } from "@/components/polar/quick-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// jsdom draws nothing, so it has no scrollIntoView.
beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
    cleanup();
});

function quick(code: QuickAskError): QuickAi {
    return {
        active: true,
        busy: false,
        messages: [],
        failure: { code, provider: "Kitani" },
        model: null,
        lastAnswer: "",
        continuing: false,
        canPaste: false,
        ask: vi.fn(),
        reset: vi.fn(),
        escape: vi.fn(),
        stop: vi.fn(),
        copy: vi.fn(),
        paste: vi.fn(),
        retry: vi.fn(),
        primary: vi.fn(),
        continueInChat: vi.fn(),
        startOver: vi.fn(),
        onKey: vi.fn(),
        navigateTo: vi.fn()
    } as unknown as QuickAi;
}

describe("QuickAiView", () => {
    it("offers to open provider settings after a content refusal", async () => {
        const onSettings = vi.fn();
        render(<QuickAiView quick={quick("provider_content")} onSettings={onSettings} />, {
            wrapper: MessagesWrapper
        });
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
        await userEvent.setup().click(screen.getByRole("button", { name: "Open Polar settings" }));
        expect(onSettings).toHaveBeenCalledWith("/polar/settings/providers");
    });

    it("still offers only a retry for a failure nobody can fix from settings", () => {
        render(<QuickAiView quick={quick("failed")} onSettings={vi.fn()} />, {
            wrapper: MessagesWrapper
        });
        expect(screen.queryByRole("button", { name: "Open Polar settings" })).toBeNull();
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    });
});

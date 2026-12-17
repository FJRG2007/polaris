// @vitest-environment jsdom

/**
 * A marketplace row's speed cell and actions as drawn: the rating word and
 * figure with where it runs and the assumptions on hover, a measured speed
 * said as measured, and the one-line actions - Install, Open in chat, Use,
 * Add API key, or one disabled button with the reason.
 */

import type { ReactNode } from "react";
import { MessagesWrapper } from "../setup/i18n";
import type { MarketItem } from "@/lib/marketplace/picks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CardFacts } from "@/components/polar/model-market-card";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RowActionButtons, SpeedCell } from "@/components/polar/model-market-row";

afterEach(cleanup);

const wrap = (node: ReactNode) => render(<MessagesWrapper>{node}</MessagesWrapper>);

const MODEL = { name: "Example-8B", kind: "text" } as unknown as MarketItem;

const FIT = {
    quant: "Q4_K_M",
    build: false,
    verdict: "fits",
    tokensPerSecond: 41.6,
    placement: "gpu",
    memoryFits: true,
    memoryBytes: 1,
    diskNeededBytes: 1,
    diskOk: true,
    maxContext: 8192,
    engine: "ollama"
} as const;

const facts = (patch: Partial<CardFacts> = {}): CardFacts => ({
    facts: { id: "example-org/Example-8B" } as CardFacts["facts"],
    refusal: null,
    fit: FIT,
    target: { name: "Workstation", measured: true, kind: "computer", id: "pc", reason: null },
    ...patch
});

describe("SpeedCell", () => {
    it("rates the estimate, says where it runs and explains the assumptions", () => {
        wrap(<SpeedCell model={MODEL} local={facts()} />);
        expect(screen.getByText("Fast")).toBeTruthy();
        expect(screen.getByText("~42 tok/s")).toBeTruthy();
        expect(screen.getByText("Fits in GPU memory")).toBeTruthy();
        const cell = document.querySelector("[data-speed-rating]")!;
        expect(cell.getAttribute("data-speed-rating")).toBe("fast");
        expect(cell.getAttribute("title")).toContain("Workstation");
        expect(cell.getAttribute("title")).toContain("Q4_K_M");
        expect(cell.getAttribute("title")).toContain("Usable: 10-25");
    });

    it("says won't run with no figure for a model that is too big", () => {
        wrap(
            <SpeedCell
                model={MODEL}
                local={facts({
                    fit: { ...FIT, verdict: "no", tokensPerSecond: 0, memoryFits: false }
                })}
            />
        );
        expect(screen.getByText("Won't run")).toBeTruthy();
        expect(screen.getByText("Too big")).toBeTruthy();
        expect(screen.queryByText(/tok\/s/)).toBeNull();
    });

    it("shows a measured speed instead of the estimate, and says so", () => {
        wrap(
            <SpeedCell
                model={MODEL}
                local={facts({ measured: { tokensPerSecond: 12.3, answers: 7 } })}
            />
        );
        expect(screen.getByText("Usable")).toBeTruthy();
        expect(screen.getByText("12.3 tok/s measured")).toBeTruthy();
    });

    it("says there is no estimate, with the reason, when nothing sizes the model", () => {
        wrap(<SpeedCell model={MODEL} local={facts({ fit: null })} />);
        expect(screen.getByText("No estimate").getAttribute("title")).toMatch(/size/);
    });

    it("draws nothing for a model that is not a text model", () => {
        const { container } = wrap(
            <SpeedCell model={{ ...MODEL, kind: "image" } as MarketItem} local={facts()} />
        );
        expect(container.textContent).toBe("");
    });
});

describe("RowActionButtons", () => {
    const handlers = () => ({ onInstall: vi.fn(), onOpenInstalled: vi.fn(), onUse: vi.fn() });

    it("installs in one click and uses a keyed provider, on one line", () => {
        const on = handlers();
        wrap(
            <RowActionButtons
                model={MODEL}
                busy={false}
                {...on}
                actions={{
                    local: {
                        kind: "install",
                        target: { kind: "computer", id: "pc" },
                        quant: "Q4_K_M"
                    },
                    online: { kind: "use", entryId: "openrouter:x", providerName: "OpenRouter" },
                    reason: null
                }}
            />
        );
        fireEvent.click(screen.getByRole("button", { name: "Install" }));
        fireEvent.click(screen.getByRole("button", { name: "Use" }));
        expect(on.onInstall).toHaveBeenCalledOnce();
        expect(on.onUse).toHaveBeenCalledWith("openrouter:x");
    });

    it("shows progress, then opens an installed model in chat", () => {
        const on = handlers();
        const { rerender } = wrap(
            <RowActionButtons
                model={MODEL}
                busy={false}
                {...on}
                actions={{ local: { kind: "installing", percent: 40 }, online: null, reason: null }}
            />
        );
        // A download in progress is a status, not a button that does nothing.
        expect(screen.getByRole("status").textContent).toBe("Installing 40%");
        expect(screen.queryByRole("button", { name: "Installing 40%" })).toBeNull();
        rerender(
            <MessagesWrapper>
                <RowActionButtons
                    model={MODEL}
                    busy={false}
                    {...on}
                    actions={{ local: { kind: "installed" }, online: null, reason: null }}
                />
            </MessagesWrapper>
        );
        fireEvent.click(screen.getByRole("button", { name: "Open in chat" }));
        expect(on.onOpenInstalled).toHaveBeenCalledOnce();
    });

    it("links to the add-key flow for the provider without a key", () => {
        wrap(
            <RowActionButtons
                model={MODEL}
                busy={false}
                {...handlers()}
                actions={{
                    local: null,
                    online: { kind: "add-key", provider: "groq", providerName: "Groq" },
                    reason: "not-local"
                }}
            />
        );
        expect(screen.getByRole("link", { name: "Add API key" }).getAttribute("href")).toBe(
            "/polar/settings/providers?addKey=groq"
        );
    });

    it("is one disabled button with the reason when nothing applies", () => {
        wrap(
            <RowActionButtons
                model={MODEL}
                busy={false}
                {...handlers()}
                actions={{ local: null, online: null, reason: "too-big" }}
            />
        );
        const status = screen.getByRole("status");
        expect(status.textContent).toBe("Unavailable");
        expect(status.getAttribute("title")).toBe("Too big for the picked place.");
        expect(screen.queryByRole("button", { name: "Unavailable" })).toBeNull();
    });
});

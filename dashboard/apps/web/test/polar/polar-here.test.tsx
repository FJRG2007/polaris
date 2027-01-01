// @vitest-environment jsdom

/**
 * The Polar button in an app's header: what it offers about the record on
 * screen, to whom, and that the record goes with the question. Every ask in the
 * list has words in both languages.
 */

import { MessagesWrapper } from "../setup/i18n";
import english from "../../messages/en-US/polar.json";
import spanish from "../../messages/es-ES/polar.json";
import { PolarHere } from "@/components/polar/polar-here";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PolarReachContext } from "@/components/polar/polar-reach";
import { ASK_GROUPS, SCREEN_ASKS, asksFor } from "@/lib/polar/screen-asks";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const SERVER = { kind: "game server", id: "srv-1", name: "Survival" };
const askAbout = vi.fn();

afterEach(() => {
    cleanup();
    askAbout.mockReset();
});

function draw(props: Partial<Parameters<typeof PolarHere>[0]> = {}, allowed = true) {
    return render(
        <PolarReachContext.Provider value={{ allowed, ask: vi.fn(), askAbout }}>
            <PolarHere about={SERVER} {...props} />
        </PolarReachContext.Provider>,
        { wrapper: MessagesWrapper }
    );
}

const open = () => fireEvent.click(screen.getByRole("button", { name: "Ask Polar" }));

describe("Polar on the record a screen shows", () => {
    it("is not drawn for an account Polar is not for, nor outside the shell", () => {
        expect(draw({}, false).container.innerHTML).toBe("");
        cleanup();
        const { container } = render(<PolarHere about={SERVER} />, { wrapper: MessagesWrapper });
        expect(container.innerHTML).toBe("");
    });

    it("sends what was typed, about that record", async () => {
        draw();
        open();
        const field = await screen.findByRole("textbox", { name: "Ask about Survival" });
        fireEvent.change(field, { target: { value: "  why is it slow?  " } });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() =>
            expect(askAbout).toHaveBeenCalledWith({ record: SERVER }, "why is it slow?", true)
        );
    });

    it("types an ask that needs finishing instead of sending it", async () => {
        draw();
        open();
        fireEvent.click(await screen.findByRole("button", { name: "Tell the players something" }));
        await waitFor(() =>
            expect(askAbout).toHaveBeenCalledWith(
                { record: SERVER },
                "Announce to the players on Survival: ",
                false
            )
        );
    });

    it("offers no change to somebody who may not make it", async () => {
        draw({ canManage: false });
        open();
        expect(await screen.findByRole("button", { name: "How is it doing?" })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Restart it in 10 minutes" })).toBeNull();
    });

    it("asks nothing when what is unsaved could not be saved, and keeps the words", async () => {
        draw({ prepare: async () => false });
        open();
        const field = await screen.findByRole("textbox");
        fireEvent.change(field, { target: { value: "improve it" } });
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        await waitFor(() =>
            expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false)
        );
        expect(askAbout).not.toHaveBeenCalled();
        expect((field as HTMLTextAreaElement).value).toBe("improve it");
    });

    it("has words for every ask, in both languages, naming the record", () => {
        for (const catalog of [english, spanish]) {
            const asks = catalog.here.asks as Record<
                string,
                Record<string, { label: string; draft: string }>
            >;
            for (const [group, entries] of Object.entries(SCREEN_ASKS))
                for (const { key } of entries) {
                    expect(asks[group]?.[key]?.label, `${group}.${key}`).toBeTruthy();
                    expect(asks[group]?.[key]?.draft, `${group}.${key}`).toContain("{name}");
                }
        }
        expect(Object.values(ASK_GROUPS).sort()).toEqual(Object.keys(SCREEN_ASKS).sort());
        expect(asksFor("toString", true)).toEqual([]);
    });
});

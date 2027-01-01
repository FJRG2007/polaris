// @vitest-environment jsdom
/**
 * The "@" menu from the keyboard: groups arrive one by one, arrows walk them,
 * Enter puts the pick in the box as a chip, Backspace takes all of it, and an
 * address or a composition never opens it.
 */

import { useRef, useState } from "react";
import { MessagesWrapper } from "../../setup/i18n";
import type { Mention } from "@/lib/polar/menu/mentions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerMenu } from "@/components/polar/menu/use-composer-menu";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const ID = "018f4b00-0000-7000-8000-000000000001";

beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
            const group = new URL(url, "http://x").searchParams.get("group");
            if (group === "projects") return new Response("{}", { status: 500 });
            return Response.json({
                rows:
                    group === "chats"
                        ? [
                              {
                                  key: `thread:${ID}`,
                                  label: "Road plan",
                                  icon: "chat",
                                  ref: { kind: "thread", id: ID }
                              }
                          ]
                        : [],
                more: false
            });
        })
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

function Composer({ onSend }: { onSend: (text: string, mentions: Mention[]) => void }) {
    const [value, setValue] = useState("");
    const [mentions, setMentions] = useState<Mention[]>([]);
    const box = useRef<HTMLTextAreaElement>(null);
    const menu = useComposerMenu({
        value,
        onValueChange: setValue,
        textarea: box,
        commands: [],
        slashGroups: [],
        atGroups: ["chats", "projects"],
        mentions,
        onMentions: setMentions,
        surface: "chat"
    });
    return (
        <div className="relative">
            {menu.list}
            {menu.fields}
            <textarea
                ref={box}
                aria-label="Message"
                value={value}
                onChange={(event) => setValue(event.target.value)}
                {...menu.textareaProps}
                onKeyDown={(event) => {
                    menu.textareaProps.onKeyDown(event);
                    if (event.defaultPrevented || event.key !== "Enter") return;
                    onSend(value, menu.active);
                }}
            />
        </div>
    );
}

function mount() {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />, { wrapper: MessagesWrapper });
    const box = screen.getByLabelText("Message") as HTMLTextAreaElement;
    const type = (text: string) => fireEvent.change(box, { target: { value: text } });
    return { box, type, onSend };
}

describe("the @ menu", () => {
    it("shows each group as it arrives, with a failed one offering another try", async () => {
        const { box, type } = mount();
        type("see @ro");
        expect(box.getAttribute("aria-expanded")).toBe("true");
        const option = await screen.findByRole("option", { name: /Road plan/ });
        expect(option.querySelector("mark")?.textContent).toBe("Ro");
        expect(await screen.findByText("Couldn't load this.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
        await waitFor(() => expect(box.getAttribute("aria-activedescendant")).toBe(option.id));
    });

    it("picks with Enter, sends the reference, and Backspace removes it whole", async () => {
        const { box, type, onSend } = mount();
        type("see @ro");
        await screen.findByRole("option", { name: /Road plan/ });
        fireEvent.keyDown(box, { key: "Enter" });
        expect(onSend).not.toHaveBeenCalled();
        expect(box.value).toBe("see @Road plan ");
        expect(screen.getByRole("list", { name: "Attached to this message" })).toBeTruthy();
        expect(screen.queryByRole("listbox")).toBeNull();
        fireEvent.keyDown(box, { key: "Enter" });
        expect(onSend).toHaveBeenCalledWith("see @Road plan ", [
            { label: "Road plan", ref: { kind: "thread", id: ID } }
        ]);
        box.setSelectionRange(14, 14);
        fireEvent.keyDown(box, { key: "Backspace" });
        expect(box.value).toBe("see ");
        expect(screen.queryByRole("list", { name: "Attached to this message" })).toBeNull();
    });

    it("closes on Escape, and stays shut for an address or while composing", async () => {
        const { box, type } = mount();
        type("@ro");
        await screen.findByRole("option", { name: /Road plan/ });
        fireEvent.keyDown(box, { key: "Escape" });
        expect(screen.queryByRole("listbox")).toBeNull();
        type("ana@ro");
        expect(screen.queryByRole("listbox")).toBeNull();
        fireEvent.compositionStart(box);
        type("@x");
        expect(screen.queryByRole("listbox")).toBeNull();
        fireEvent.compositionEnd(box);
        expect(screen.getByRole("listbox")).toBeTruthy();
    });
});

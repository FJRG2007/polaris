// @vitest-environment jsdom

/**
 * The typing line never moves the conversation (BUG-0167).
 *
 * It sits between the messages and the box, so a line that took more room
 * once somebody started writing pushed the messages up under the reader's
 * pointer. The slot is one fixed box, the same with nobody writing and with
 * three long names, and the words are cut rather than wrapped.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { TYPING_SLOT, TypingLine } from "@/app/(app)/chat/typing-line";

afterEach(() => cleanup());

const slot = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-typing-slot]");
const classes = (element: HTMLElement | null) => new Set((element?.className ?? "").split(/\s+/).filter(Boolean));

describe("the typing line", () => {
    it("keeps the same fixed box with nobody writing and with long names", () => {
        const empty = render(<TypingLine typists={[]} viewerId="me" />, { wrapper: MessagesWrapper });
        const idle = classes(slot(empty.container));
        cleanup();
        const long = "Maximiliana Alexandrovna Konstantinopolskaya-Vandermeer";
        const busy = render(
            <TypingLine
                typists={[
                    { userId: "a", name: long, activity: "typing" },
                    { userId: "b", name: long, activity: "typing" }
                ]}
                viewerId="me"
            />,
            { wrapper: MessagesWrapper }
        );
        const writing = slot(busy.container);
        expect(writing?.textContent).toContain(long);
        for (const name of TYPING_SLOT.split(" ")) {
            expect(idle.has(name), `idle slot lacks ${name}`).toBe(true);
            expect(classes(writing).has(name), `busy slot lacks ${name}`).toBe(true);
        }
        // One fixed line that can neither grow nor be squeezed, and cuts what does not fit.
        for (const name of ["h-4", "leading-4", "shrink-0", "overflow-hidden"]) expect(TYPING_SLOT.split(" ")).toContain(name);
        expect(classes(writing).has("truncate")).toBe(true);
        expect(writing?.getAttribute("title")).toContain(long);
    });

    it("leaves the viewer's own typing out", () => {
        const { container } = render(<TypingLine typists={[{ userId: "me", name: "Me", activity: "typing" }]} viewerId="me" />, {
            wrapper: MessagesWrapper
        });
        expect(slot(container)?.textContent).toBe("");
    });
});

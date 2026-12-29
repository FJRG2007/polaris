// @vitest-environment jsdom

/**
 * An Overview card opens from its title.
 *
 * It used to carry an arrow button beside the title for that, a second, smaller
 * target for the same place. The title is the way in now, and there is nothing
 * else in the heading that goes there.
 */

import { MessagesWrapper } from "../setup/i18n";
import { ListChecks } from "lucide-react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { WidgetCard } from "@/app/(app)/home/widget-card";

afterEach(cleanup);

describe("an Overview card's heading", () => {
    it("opens the screen behind it from the title, and from nothing else", () => {
        render(
            <WidgetCard title="My work" icon={ListChecks} href="/tasks">
                <p>body</p>
            </WidgetCard>,
            { wrapper: MessagesWrapper }
        );
        const links = screen.getAllByRole("link");
        expect(links).toHaveLength(1);
        expect(links[0]!.textContent).toBe("My work");
        expect(links[0]!.getAttribute("href")).toBe("/tasks");
    });

    it("is plain text when the card is not a window onto a screen", () => {
        render(
            <WidgetCard title="Polar" icon={ListChecks}>
                <p>body</p>
            </WidgetCard>,
            { wrapper: MessagesWrapper }
        );
        expect(screen.queryByRole("link")).toBeNull();
        expect(screen.getByRole("heading", { name: "Polar" })).toBeDefined();
    });
});

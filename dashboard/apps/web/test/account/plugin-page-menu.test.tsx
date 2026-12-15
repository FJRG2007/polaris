// @vitest-environment jsdom
/**
 * A device's pages are a section of their own: every page keeps its actions
 * (rename, move, duplicate, delete) in its own menu, opened from its "..." or
 * by a right-click on it, and Add a page stays a button beside them.
 */

import { listenForRowMenus } from "@polaris/ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useLocale: () => "en-US",
    useTranslations: () => (key: string, values?: Record<string, string | number>) =>
        values ? `${key} ${Object.values(values).join(" ")}` : key
}));

const { PluginPageBar } = await import("@/app/(app)/account/plugins/plugin-pages");

afterEach(cleanup);

function open(trigger: HTMLElement) {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
}

describe("the pages section", () => {
    it("keeps each page's actions in its own menu, acting on that page", async () => {
        const onRequest = vi.fn(async () => null);
        render(
            <PluginPageBar
                values={{ "@pages": 3 }}
                page={1}
                onSelect={() => {}}
                onRequest={onRequest}
            />
        );
        expect(screen.getByRole("heading", { name: "plugins.pages.title" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "plugins.pages.add" })).toBeTruthy();
        // No page action is laid out on the page itself.
        expect(screen.queryByText("plugins.pages.duplicate")).toBeNull();
        open(screen.getByLabelText("plugins.pages.menu plugins.pages.numbered 2"));
        for (const item of ["rename", "moveLeft", "moveRight", "duplicate", "delete"]) {
            await waitFor(() =>
                expect(screen.getByRole("menuitem", { name: `plugins.pages.${item}` })).toBeTruthy()
            );
        }
        fireEvent.click(screen.getByRole("menuitem", { name: "plugins.pages.moveLeft" }));
        await waitFor(() =>
            expect(onRequest).toHaveBeenCalledWith({ op: "page-move", page: 2, to: 1 })
        );
    });

    it("leaves an action that cannot run in the menu, saying why, and does nothing with it", async () => {
        const onRequest = vi.fn(async () => null);
        render(
            <PluginPageBar
                values={{ "@pages": 2 }}
                page={1}
                onSelect={() => {}}
                onRequest={onRequest}
            />
        );
        open(screen.getByLabelText("plugins.pages.menu plugins.pages.numbered 1"));
        const left = await screen.findByRole("menuitem", { name: "plugins.pages.moveLeft" });
        expect(left.getAttribute("aria-disabled")).toBe("true");
        expect(left.getAttribute("title")).toBe("plugins.pages.first");
        fireEvent.click(left);
        expect(onRequest).not.toHaveBeenCalled();
    });

    it("opens a page's menu on a right-click on that page", async () => {
        const stop = listenForRowMenus(document);
        render(
            <PluginPageBar
                values={{ "@pages": 2 }}
                page={1}
                onSelect={() => {}}
                onRequest={async () => null}
            />
        );
        fireEvent.contextMenu(screen.getByRole("button", { name: "plugins.pages.numbered 2" }), {
            button: 2,
            clientX: 40,
            clientY: 20
        });
        await screen.findByRole("menuitem", { name: "plugins.pages.rename" });
        stop();
    });
});

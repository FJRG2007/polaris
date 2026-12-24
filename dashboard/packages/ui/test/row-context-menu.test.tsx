// @vitest-environment jsdom
/**
 * A right-click on a row opens the row's three-dot menu at the pointer, in
 * every table and list, while a screen's own menu, a field and a selection
 * keep theirs.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger
} from "../src/components/dropdown-menu";
import { listenForRowMenus, rowMenuTrigger } from "../src/lib/row-context-menu";

afterEach(cleanup);

function Row({ name }: { name: string }) {
    return (
        <div data-testid={`row-${name}`}>
            <span>{name}</span>
            <a href={`/items/${name}`}>open {name}</a>
            <input aria-label={`rename ${name}`} />
            <DropdownMenu>
                <DropdownMenuTrigger aria-label={`options ${name}`}>...</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem>Delete {name}</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
}

describe("row context menus", () => {
    it("finds the one trigger of a table row, and of a box among boxes", () => {
        render(
            <>
                <table>
                    <tbody>
                        <tr data-testid="tr">
                            <td>Name</td>
                            <td>
                                <DropdownMenu>
                                    <DropdownMenuTrigger aria-label="table options">
                                        ...
                                    </DropdownMenuTrigger>
                                </DropdownMenu>
                            </td>
                        </tr>
                    </tbody>
                </table>
                <div>
                    <Row name="alpha" />
                    <Row name="beta" />
                </div>
            </>
        );
        expect(rowMenuTrigger(screen.getByText("Name"))).toBe(
            screen.getByLabelText("table options")
        );
        expect(rowMenuTrigger(screen.getByText("beta"))).toBe(
            screen.getByLabelText("options beta")
        );
        // A field and a link keep the browser's menu.
        expect(rowMenuTrigger(screen.getByLabelText("rename beta"))).toBeNull();
        expect(rowMenuTrigger(screen.getByText("open beta"))).toBeNull();
    });

    it("finds nothing for a lone menu on a page that is not a row", () => {
        render(
            <main>
                <h1>Title</h1>
                <DropdownMenu>
                    <DropdownMenuTrigger aria-label="page options">...</DropdownMenuTrigger>
                </DropdownMenu>
            </main>
        );
        expect(rowMenuTrigger(screen.getByText("Title"))).toBeNull();
    });

    it("finds nothing between two parts of a page that each hold one menu", () => {
        // A plugin's editor: a header with its own menu beside a panel whose
        // one menu is a picker; a right-click on the panel's empty space
        // opened the picker ("Find an action") as if the panel were a row.
        render(
            <main>
                <header>
                    <h1>Stream 100</h1>
                    <DropdownMenu>
                        <DropdownMenuTrigger aria-label="settings file">...</DropdownMenuTrigger>
                    </DropdownMenu>
                </header>
                <div>
                    <section>
                        <p>Knob 1</p>
                        <div>
                            <DropdownMenu>
                                <DropdownMenuTrigger aria-label="pick an action">
                                    ...
                                </DropdownMenuTrigger>
                            </DropdownMenu>
                        </div>
                    </section>
                </div>
                <div>
                    <p>Empty space</p>
                    <DropdownMenu>
                        <DropdownMenuTrigger aria-label="another panel">...</DropdownMenuTrigger>
                    </DropdownMenu>
                </div>
            </main>
        );
        expect(rowMenuTrigger(screen.getByText("Knob 1"))).toBeNull();
        expect(rowMenuTrigger(screen.getByText("Empty space"))).toBeNull();
        expect(rowMenuTrigger(screen.getByText("Stream 100"))).toBeNull();
    });

    it("opens the row's menu on a right-click, and leaves a click a screen already took", async () => {
        const stop = listenForRowMenus(document);
        render(
            <div>
                <Row name="alpha" />
                <Row name="beta" />
            </div>
        );
        const taken = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
        taken.preventDefault();
        screen.getByText("alpha").dispatchEvent(taken);
        expect(screen.getByLabelText("options alpha").getAttribute("aria-expanded")).toBe("false");

        const click = new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 40,
            clientY: 60
        });
        screen.getByText("beta").dispatchEvent(click);
        expect(click.defaultPrevented).toBe(true);
        await waitFor(() => expect(screen.getByText("Delete beta")).toBeTruthy());
        stop();
    });
});

// @vitest-environment jsdom

/**
 * The menu's search field and its Export button, used the way a waiter and a
 * manager would: "/" to search, Escape to clear, and one Export button that
 * offers the two formats.
 */

import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        i18nProvider: { useClient: () => "browser", useLocale: () => "en-US" },
        runAction: { runAction: async <T,>(call: () => Promise<T>) => call() }
    }
}));

import { ExportMenu } from "@polaris-app/hospitality/src/screens/export-menu";
import { Highlight, NoMatch, ProductSearch } from "@polaris-app/hospitality/src/screens/product-search";

afterEach(cleanup);

function Search() {
    const [value, setValue] = useState("");
    return (
        <>
            <button type="button">elsewhere</button>
            <ProductSearch value={value} onChange={setValue} />
            <output data-testid="value">{value}</output>
        </>
    );
}

describe("ProductSearch", () => {
    it("takes the caret on '/' and empties on Escape", async () => {
        const user = userEvent.setup();
        render(<Search />);
        const field = screen.getByRole("searchbox", { name: "Search products" });
        await user.keyboard("/");
        expect(document.activeElement).toBe(field);
        await user.keyboard("caña");
        expect(screen.getByTestId("value").textContent).toBe("caña");
        await user.keyboard("{Escape}");
        expect(screen.getByTestId("value").textContent).toBe("");
        await user.keyboard("{Escape}");
        expect(document.activeElement).not.toBe(field);
    });

    it("does not steal '/' typed into another field", () => {
        render(
            <>
                <input aria-label="note" />
                <Search />
            </>
        );
        const note = screen.getByRole("textbox", { name: "note" });
        note.focus();
        fireEvent.keyDown(note, { key: "/" });
        expect(document.activeElement).toBe(note);
    });

    it("clears from its own button", async () => {
        const user = userEvent.setup();
        render(<Search />);
        await user.type(screen.getByRole("searchbox"), "tinto");
        await user.click(screen.getByRole("button", { name: "Clear search" }));
        expect(screen.getByTestId("value").textContent).toBe("");
        expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    });
});

describe("Highlight and NoMatch", () => {
    it("marks the matched part of a name", () => {
        const { container } = render(<Highlight text="Croquetas de jamón" query="JAMON" />);
        expect([...container.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["jamón"]);
        expect(container.textContent).toBe("Croquetas de jamón");
    });

    it("names the query and offers to clear it", async () => {
        const onClear = vi.fn();
        render(<NoMatch query="  zebra " onClear={onClear} />);
        expect(screen.getByRole("status").textContent).toContain('No product matches "zebra"');
        await userEvent.setup().click(screen.getByRole("button", { name: "Clear search" }));
        expect(onClear).toHaveBeenCalledOnce();
    });
});

describe("ExportMenu", () => {
    it("is one button that offers Excel and CSV", async () => {
        const user = userEvent.setup();
        const onExport = vi.fn();
        render(<ExportMenu onExport={onExport} />);
        expect(screen.getAllByRole("button")).toHaveLength(1);
        await user.click(screen.getByRole("button", { name: "Export" }));
        expect((await screen.findAllByRole("menuitem")).map((i) => i.textContent)).toEqual(["Excel (.xlsx)", "CSV (.csv)"]);
        await user.click(screen.getByRole("menuitem", { name: "CSV (.csv)" }));
        expect(onExport).toHaveBeenCalledWith("csv");
        await user.click(screen.getByRole("button", { name: "Export" }));
        await user.click(await screen.findByRole("menuitem", { name: "Excel (.xlsx)" }));
        expect(onExport).toHaveBeenLastCalledWith("xlsx");
    });
});

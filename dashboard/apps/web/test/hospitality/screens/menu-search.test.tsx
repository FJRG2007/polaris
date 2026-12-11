// @vitest-environment jsdom

/**
 * The menu's search field, used the way a waiter would: "/" to search and
 * Escape to clear.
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

import { CameraScanButton, Highlight, NoMatch, ProductSearch, useBarcodeScanner } from "@polaris-app/hospitality/src/screens/product-search";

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

describe("scanning a code", () => {
    function Order({ onTake }: { onTake: (code: string) => boolean }) {
        const [value, setValue] = useState("");
        return (
            <>
                <button type="button">last tapped</button>
                <ProductSearch value={value} onChange={setValue} onSubmit={onTake} />
                <output data-testid="value">{value}</output>
            </>
        );
    }

    it("puts an exact code on the order on Enter and empties the field for the next", async () => {
        const user = userEvent.setup();
        const onTake = vi.fn((code: string) => code === "8410000000017");
        render(<Order onTake={onTake} />);
        const field = screen.getByRole("searchbox");
        await user.type(field, "8410000000017{Enter}");
        expect(onTake).toHaveBeenCalledWith("8410000000017");
        expect(screen.getByTestId("value").textContent).toBe("");
        expect(document.activeElement).toBe(field);
    });

    it("only filters, and puts the keyboard away, when the code is not one product's", async () => {
        const user = userEvent.setup();
        render(<Order onTake={() => false} />);
        const field = screen.getByRole("searchbox");
        await user.type(field, "8410{Enter}");
        expect(screen.getByTestId("value").textContent).toBe("8410");
        expect(document.activeElement).not.toBe(field);
    });
});

describe("useBarcodeScanner", () => {
    function Scanner({ onCode }: { onCode: (code: string) => void }) {
        useBarcodeScanner(onCode);
        return (
            <>
                <button type="button" onClick={() => onCode("clicked")}>last tapped</button>
                <input aria-label="note" />
            </>
        );
    }

    /** Keys as a scanner sends them: a few ms apart. */
    function burst(target: Element, text: string, gap: number) {
        let at = 1000;
        for (const key of [...text, "Enter"]) {
            const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
            Object.defineProperty(event, "timeStamp", { value: (at += gap) });
            target.dispatchEvent(event);
        }
    }

    it("reads a scanner with no field focused, and keeps its Enter from pressing the focused button", () => {
        const onCode = vi.fn();
        render(<Scanner onCode={onCode} />);
        const button = screen.getByRole("button", { name: "last tapped" });
        button.focus();
        burst(button, "8410000000017", 6);
        expect(onCode).toHaveBeenCalledExactlyOnceWith("8410000000017");
    });

    it("leaves typing alone: slow keys, and keys into a field", () => {
        const onCode = vi.fn();
        render(<Scanner onCode={onCode} />);
        burst(document.body, "8410000000017", 120);
        burst(screen.getByRole("textbox", { name: "note" }), "8410000000017", 6);
        expect(onCode).not.toHaveBeenCalled();
    });
});

describe("CameraScanButton", () => {
    it("is not offered where the browser cannot read barcodes", async () => {
        render(<CameraScanButton onCode={() => undefined} />);
        await Promise.resolve();
        expect(screen.queryByRole("button", { name: "Scan a barcode" })).toBeNull();
    });

    it("is offered where the browser reads product barcodes with a camera", async () => {
        class FakeDetector {
            static getSupportedFormats = async () => ["ean_13", "qr_code"];
            async detect() {
                return [];
            }
        }
        vi.stubGlobal("BarcodeDetector", FakeDetector);
        Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
        try {
            render(<CameraScanButton onCode={() => undefined} />);
            expect(await screen.findByRole("button", { name: "Scan a barcode" })).toBeTruthy();
        } finally {
            vi.unstubAllGlobals();
            Reflect.deleteProperty(navigator, "mediaDevices");
        }
    });

    it("is not offered by a reader that only knows QR codes", async () => {
        class QrOnly {
            static getSupportedFormats = async () => ["qr_code"];
            async detect() {
                return [];
            }
        }
        vi.stubGlobal("BarcodeDetector", QrOnly);
        Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
        try {
            render(<CameraScanButton onCode={() => undefined} />);
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(screen.queryByRole("button", { name: "Scan a barcode" })).toBeNull();
        } finally {
            vi.unstubAllGlobals();
            Reflect.deleteProperty(navigator, "mediaDevices");
        }
    });
});

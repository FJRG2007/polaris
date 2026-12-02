// @vitest-environment jsdom
/**
 * BUG-0205: Hospitality exports the way the rest of Polaris does - one Export
 * button that opens the formats - never an "Excel" and a "CSV" button side by
 * side. The control is pressed here, and pinned in source so a new screen
 * cannot bring the pair back.
 */

import fs from "node:fs";
import path from "node:path";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const t = (key: string) => key;
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({ useHospitalityT: () => t }));

const { ExportMenu, ExportSubmenu, EXPORT_FORMATS } = await import("@polaris-app/hospitality/src/screens/export-menu");
const { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } = await import("@polaris/ui");

const app = path.resolve(__dirname, "../../../../hospitality");

/** Every source file of the app, so a screen added later is covered too. */
function sources(dir = path.join(app, "src")): [string, string][] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return sources(full);
        return /\.tsx?$/.test(entry.name) ? [[path.relative(app, full), fs.readFileSync(full, "utf8")] as [string, string]] : [];
    });
}

afterEach(cleanup);

describe("the export control", () => {
    it("is one Export button that opens the formats", async () => {
        const user = userEvent.setup();
        const onExport = vi.fn();
        render(<ExportMenu onExport={onExport} />);
        const trigger = screen.getByRole("button", { name: "exportMenu.export" });
        expect(screen.queryByRole("menuitem")).toBeNull();
        await user.click(trigger);
        expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["exportMenu.xlsx", "exportMenu.csv"]);
        await user.click(screen.getByRole("menuitem", { name: "exportMenu.csv" }));
        expect(onExport).toHaveBeenCalledExactlyOnceWith("csv");
    });

    it("hands back Excel when Excel is picked", async () => {
        const user = userEvent.setup();
        const onExport = vi.fn();
        render(<ExportMenu onExport={onExport} />);
        await user.click(screen.getByRole("button", { name: "exportMenu.export" }));
        await user.click(screen.getByRole("menuitem", { name: "exportMenu.xlsx" }));
        expect(onExport).toHaveBeenCalledExactlyOnceWith("xlsx");
    });

    it("stays shut while there is nothing to export", () => {
        render(<ExportMenu disabled onExport={vi.fn()} />);
        expect((screen.getByRole("button", { name: "exportMenu.export" }) as HTMLButtonElement).disabled).toBe(true);
    });

    it("keeps a screen's primary-action mark and Polaris's own sizes", () => {
        render(<ExportMenu variant="primary" data-primary-action onExport={vi.fn()} />);
        const trigger = screen.getByRole("button", { name: "exportMenu.export" });
        expect(trigger.hasAttribute("data-primary-action")).toBe(true);
        expect(trigger.className).toContain("[html[data-hosp-touch=on]_&]:min-h-11");
    });

    it("offers the same formats as a submenu inside a menu already open", async () => {
        const user = userEvent.setup();
        const onExport = vi.fn();
        render(
            <DropdownMenu>
                <DropdownMenuTrigger>more</DropdownMenuTrigger>
                <DropdownMenuContent>
                    <ExportSubmenu onExport={onExport} />
                </DropdownMenuContent>
            </DropdownMenu>
        );
        await user.click(screen.getByRole("button", { name: "more" }));
        // By keyboard: jsdom has no geometry, so a pointer leaving the trigger shuts the submenu.
        await user.keyboard("{ArrowDown}");
        expect(document.activeElement?.textContent).toContain("exportMenu.export");
        await user.keyboard("{ArrowRight}");
        expect((await screen.findByRole("menuitem", { name: "exportMenu.xlsx" })) === document.activeElement).toBe(true);
        await user.keyboard("{Enter}");
        expect(onExport).toHaveBeenCalledExactlyOnceWith("xlsx");
    });
});

describe("Hospitality's exports", () => {
    const all = sources();

    it("never offer a button or menu item per format", () => {
        const perFormat = /on(Click|Select)=\{\(\)\s*=>\s*(void\s+)?\w+\(\s*"(csv|xlsx|xls|json|pdf|ods)"\s*\)\s*\}/;
        expect(all.filter(([, source]) => perFormat.test(source)).map(([file]) => file)).toEqual([]);
    });

    it("carry no per-format export label in either language", () => {
        for (const locale of ["en-US", "es-ES"]) {
            const messages = JSON.parse(fs.readFileSync(path.join(app, `messages/${locale}/hospitality.json`), "utf8")) as Record<string, unknown>;
            const labels: string[] = [];
            const walk = (node: unknown, trail: string) => {
                if (trail === "exportMenu") return; // the shared control's own format names
                if (node && typeof node === "object") for (const [key, value] of Object.entries(node)) walk(value, trail ? `${trail}.${key}` : key);
                else if (/(^|\.)(excel|csv|exportAs|export(Excel|Csv|Json|Pdf))$/.test(trail)) labels.push(trail);
            };
            walk(messages, "");
            expect(labels, locale).toEqual([]);
        }
    });

    it.each(["reports-screen.tsx", "invoice-book.tsx", "stock-ledger.tsx", "clock-report.tsx", "menu-screen.tsx"])(
        "%s exports through the shared control",
        (file) => {
            const source = all.find(([name]) => name.endsWith(path.join("screens", file)))?.[1] ?? "";
            expect(source).toMatch(/<Export(Menu|Submenu)\b/);
        }
    );

    it("offers Excel and CSV, in that order", () => {
        expect(EXPORT_FORMATS).toEqual(["xlsx", "csv"]);
    });
});

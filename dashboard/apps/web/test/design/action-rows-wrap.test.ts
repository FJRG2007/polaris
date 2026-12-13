/**
 * A row of buttons wraps instead of squeezing them.
 *
 * A dialog's footer is a flex row of buttons. Without `flex-wrap` it keeps
 * every button on one line however narrow the dialog gets - a phone, the
 * account's text size turned up, a zoomed window, a longer translation - and
 * the buttons spill past the dialog's edge or into each other (the share
 * dialog's Cancel/Share and Copy link/History/Done). With it, a button that no
 * longer fits moves to the next line, the same `gap` apart.
 *
 * Checked across every app and package: an end-aligned row (`justify-end`)
 * whose first child is a button, and a spread footer (`justify-between`, ruled
 * off with `border-t`) that opens with a button, a group of them or a labeled
 * switch, must carry `flex-wrap`. A tile's strip that opens with a truncating
 * name (`min-w-0`) is left to truncate. `DialogFooter`
 * itself wraps (`packages/ui/src/components/dialog.tsx`).
 *
 * The exception is a table row's own actions (a switch, edit, a menu) in a
 * cell: the column is as wide as they are, so wrapping stacks them one on top
 * of the other and makes every row three times taller (BUG-0385). Those rows
 * say `flex-nowrap`, and a wrapping one inside a `<td>` is refused.
 */

import { describe, expect, it } from "vitest";
import { join, relative, resolve } from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";

const DASHBOARD = resolve(import.meta.dirname, "../../../..");
const ROOTS = [join(DASHBOARD, "apps"), join(DASHBOARD, "packages")];
const SKIP = new Set(["node_modules", ".next", "dist", "build", "out", "test", "coverage"]);

/** A `<div className="...">` that opens on its own line. */
const ROW = /^\s*<div className="([^"]*)">\s*$/;
/** Layouts a row is not: a column, an overlay, or one that already decides its own wrapping. */
const NOT_A_ROW =
    /^(flex-wrap|flex-nowrap|flex-col|flex-col-reverse|absolute|fixed|hidden|(sm|md|lg|xl):flex-\S+)$/;
const BUTTON_FIRST =
    /^\s*(\{|<Button\b|<DialogClose\b|<AlertDialogCancel\b|<AlertDialogAction\b|<IconButton\b|<button\b)/;

function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        if (SKIP.has(name)) return [];
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return files(path);
        return path.endsWith(".tsx") ? [path] : [];
    });
}

/** The lines inside the row opened at `index`, up to its own closing tag. */
function rowBody(lines: readonly string[], index: number): string[] {
    const indent = /^\s*/.exec(lines[index] ?? "")?.[0] ?? "";
    const end = lines.findIndex((line, at) => at > index && line.startsWith(`${indent}</div>`));
    return lines.slice(index + 1, end === -1 ? index + 1 : end);
}

/** Whether the line at `index` sits inside a table cell opened just above it. */
function insideCell(lines: readonly string[], index: number): boolean {
    for (let at = index - 1; at >= Math.max(0, index - 15); at--) {
        if (lines[at]!.includes("</td>")) return false;
        if (/<td\b/.test(lines[at]!)) return true;
    }
    return false;
}

/** Every end-aligned row inside a table cell that wraps, as `file:line`. */
function stackedCellRows(): string[] {
    const found: string[] = [];
    for (const file of ROOTS.flatMap(files)) {
        const lines = readFileSync(file, "utf8").split("\n");
        lines.forEach((line, index) => {
            const classes = ROW.exec(line)?.[1]?.split(/\s+/);
            if (
                !classes?.includes("flex") ||
                !classes.includes("justify-end") ||
                !classes.includes("flex-wrap")
            )
                return;
            if (insideCell(lines, index)) found.push(`${relative(DASHBOARD, file)}:${index + 1}`);
        });
    }
    return found;
}

/** Every row of buttons that does not wrap, as `file:line`. */
function squeezedRows(): string[] {
    const found: string[] = [];
    for (const file of ROOTS.flatMap(files)) {
        const lines = readFileSync(file, "utf8").split("\n");
        lines.forEach((line, index) => {
            const classes = ROW.exec(line)?.[1]?.split(/\s+/);
            if (
                !classes ||
                !classes.includes("flex") ||
                classes.some((name) => NOT_A_ROW.test(name))
            )
                return;
            const endRow =
                !insideCell(lines, index) &&
                classes.includes("justify-end") &&
                classes.some((name) => name.startsWith("gap-")) &&
                BUTTON_FIRST.test(lines[index + 1] ?? "");
            const footer =
                classes.includes("justify-between") &&
                classes.some((name) => name.startsWith("border-t")) &&
                (/^\s*(<div className="flex\b|<label\b)/.test(lines[index + 1] ?? "") ||
                    BUTTON_FIRST.test(lines[index + 1] ?? "")) &&
                rowBody(lines, index).some((next) => /<Button\b/.test(next));
            if (endRow || footer) found.push(`${relative(DASHBOARD, file)}:${index + 1}`);
        });
    }
    return found;
}

describe("Rows of buttons", () => {
    // Reads every component in the dashboard: give a busy machine time to.
    it("wrap when the dialog is too narrow for them", { timeout: 60_000 }, () => {
        expect(squeezedRows()).toEqual([]);
    });

    // A table row's actions stay on one line: the cell is as wide as they are.
    it("keep a table row's own actions on one line", { timeout: 60_000 }, () => {
        expect(stackedCellRows()).toEqual([]);
    });

    it("keep the share dialog's footer groups wrapping and unsqueezed", () => {
        const source = readFileSync(
            join(DASHBOARD, "apps/web/src/components/access/share-dialog.tsx"),
            "utf8"
        );
        const footer = source.slice(
            source.lastIndexOf('justify-between gap-2 border-t border-border pt-3">')
        );
        const group =
            /<div className="([^"]*)">/.exec(footer.slice(footer.indexOf("\n")))?.[1] ?? "";
        expect(group.split(/\s+/)).toContain("flex-wrap");
        // `min-w-0` would let the group shrink below its buttons and spill them into Done.
        expect(group.split(/\s+/)).not.toContain("min-w-0");
    });
});

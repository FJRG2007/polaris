// @vitest-environment jsdom
/**
 * A page's Save / Discard / Create bar is `FloatingSaveBar` from `@polaris/ui`
 * (BUG-0294): a floating card clear of the window's edges, never a full-width
 * strip glued to the bottom. Every screen used to draw its own, in a different
 * radius, border and shadow each, so a new one is refused here unless it is
 * one of the sticky rows below that are not a save bar.
 */

import { FloatingSaveBar } from "@polaris/ui";
import { join, relative, resolve, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

const DASHBOARD = resolve(import.meta.dirname, "../../../..");
const ROOTS = [
    join(DASHBOARD, "packages/ui/src"),
    ...readdirSync(join(DASHBOARD, "apps"))
        .map((app) => join(DASHBOARD, "apps", app, "src"))
        .filter((dir) => existsSync(dir))
];

/** Sticky to the bottom, but not a save bar. */
const NOT_A_SAVE_BAR = new Set([
    // The component itself.
    "packages/ui/src/components/floating-save-bar.tsx",
    // A table's totals row and its corner cell.
    "apps/crm/src/screens/record-table.tsx",
    "apps/crm/src/screens/totals-row.tsx",
    // The footer of a dialog's scrolling body, inside the dialog's own edges.
    "apps/hospitality/src/screens/pricing-panel.tsx",
    // The "jump to the latest message" button over a conversation.
    "apps/web/src/app/(app)/chat/channel-view.tsx",
    // The POS quantity strip (1-9) floating over the product grid.
    "apps/hospitality/src/screens/pda-browse.tsx",
    // The bar that runs one control on several selected devices: nothing to save.
    "apps/places/src/screens/devices/quick-batch.tsx",
    // A game's Play button kept in reach on a phone: nothing to save.
    "apps/arcade/src/screens/party/hub.tsx"
]);

const STICKY_BOTTOM = /\bsticky\b[^"`]*\bbottom-/;

function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        if (name === "node_modules") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path, out);
        else if (path.endsWith(".tsx")) out.push(path);
    }
    return out;
}

afterEach(() => cleanup());

describe("floating save bar", () => {
    it("is the only bar stuck to the bottom of a page", () => {
        const offenders = ROOTS.flatMap((root) => walk(root))
            .map((path) => relative(DASHBOARD, path).split(sep).join("/"))
            .filter((file) => !NOT_A_SAVE_BAR.has(file))
            .filter((file) => STICKY_BOTTOM.test(readFileSync(join(DASHBOARD, file), "utf8")));
        expect(offenders).toEqual([]);
    });

    it("floats clear of the edges, with its own border and shadow", () => {
        render(
            <FloatingSaveBar status="2 changes not saved">
                <button type="button">Save</button>
            </FloatingSaveBar>
        );
        const bar = screen.getByText("Save").closest("[data-floating-save-bar]");
        expect(bar).not.toBeNull();
        const classes = bar!.className;
        expect(classes).toContain("sticky");
        expect(classes).toContain("rounded-lg");
        expect(classes).toContain("border");
        expect(classes).toContain("shadow-popover");
        expect(classes).not.toContain("bottom-0");
        expect(classes).toContain("flex-wrap");
        // The status wraps above the buttons instead of squeezing them.
        expect(screen.getByText("2 changes not saved").className).toContain("min-w-0");
    });

    it("draws no status line when there is nothing to say", () => {
        const { container } = render(
            <FloatingSaveBar>
                <button type="button">Save</button>
            </FloatingSaveBar>
        );
        const bar = container.querySelector("[data-floating-save-bar]");
        expect(bar?.children.length).toBe(1);
    });
});

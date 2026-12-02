// @vitest-environment jsdom

/**
 * A phone screen's close takes one press after scrolling (BUG-0209, BUG-0211),
 * and the header's search sits with the controls beside it (BUG-0208).
 *
 * iOS stops a scroller that is still gliding when it is touched, and WebKit
 * does not make that touch a click (its `click-events-during-momentum-scroll-
 * in-overflow` test). The account screen and the rail's phone screen had their
 * X inside the box that scrolls, so the X that was scrolled back to took two
 * presses. `DialogScreen` keeps the bar outside it; the sweep below keeps every
 * whole-screen dialog that draws its own close from putting it back inside.
 */

import { join } from "node:path";
import { readdir, readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppShell, Dialog, DialogScreen, MobileNav } from "@polaris/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

afterEach(cleanup);

function Screen({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
    return (
        <Dialog open onOpenChange={onOpenChange}>
            <DialogScreen title="You" closeLabel="Close">
                {Array.from({ length: 40 }, (_, index) => (
                    <a key={index} href={`#row-${index}`}>
                        Row {index}
                    </a>
                ))}
            </DialogScreen>
        </Dialog>
    );
}

describe("DialogScreen", () => {
    it("keeps the close outside the box that scrolls, and one press after a scroll closes it", () => {
        const onOpenChange = vi.fn();
        render(<Screen onOpenChange={onOpenChange} />);
        const dialog = screen.getByRole("dialog");
        const close = screen.getByRole("button", { name: "Close" });
        const scroller = dialog.querySelector<HTMLElement>("[data-dialog-scroll]")!;
        expect(scroller.className).toMatch(/\boverflow-y-auto\b/);
        expect(scroller.contains(screen.getByText("Row 39"))).toBe(true);
        expect(scroller.contains(close)).toBe(false);
        // The surface itself does not scroll on a phone screen: it clips, and
        // only the body under the bar moves.
        expect(dialog.className).toMatch(/\boverflow-hidden\b/);
        expect(dialog.className).not.toMatch(/(^|\s)overflow-y-auto(\s|$)/);
        scroller.scrollTop = 2000;
        fireEvent.scroll(scroller);
        fireEvent.click(close);
        expect(onOpenChange).toHaveBeenCalledTimes(1);
        expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("is what the rail's phone screen is drawn with", () => {
        render(
            <MobileNav phoneTitle="Overview">
                <a href="#a">A</a>
            </MobileNav>
        );
        fireEvent.click(screen.getByRole("button", { name: /navigation/i }));
        const dialog = screen.getByRole("dialog");
        const close = screen.getByRole("button", { name: "Close" });
        expect(dialog.querySelector("[data-dialog-scroll]")?.contains(close)).toBe(false);
        fireEvent.click(close);
        expect(screen.queryByRole("dialog")).toBeNull();
    });
});

/** Every source under the web app and the shared UI. */
async function sources(dir: string): Promise<string[]> {
    const found: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) found.push(...(await sources(path)));
        else if (/\.tsx$/.test(entry.name)) found.push(path);
    }
    return found;
}

describe("whole-screen dialogs", () => {
    it("never draw their own close inside a surface that scrolls", async () => {
        const roots = [join(__dirname, "..", "..", "src"), join(__dirname, "..", "..", "..", "..", "packages", "ui", "src")];
        const offenders: string[] = [];
        const files: { file: string; text: string }[] = [];
        for (const root of roots) {
            for (const file of await sources(root)) files.push({ file, text: await readFile(file, "utf8") });
        }
        // Class strings kept in a constant (`className={SEARCH_BOX}`), by name.
        const constants = new Map<string, string>();
        for (const { text } of files) {
            for (const [, name, value] of text.matchAll(/export const (\w+) =\s*"([^"]*)"/g)) constants.set(name!, value!);
        }
        for (const { file, text } of files) {
            // An opening <DialogContent ...> tag that fills a phone and drops
            // the corner close: its own close then lives in its children, so
            // the surface must not be the thing that scrolls.
            for (const match of text.matchAll(/<DialogContent[^>]*?>/gs)) {
                const tag = match[0];
                if (!/phone="full"/.test(tag) || !/showClose=\{false\}/.test(tag)) continue;
                const named = /className=\{(\w+)\}/.exec(tag)?.[1];
                const classes = named ? (constants.get(named) ?? "") : tag;
                if (!/overflow-hidden/.test(classes)) offenders.push(file.replace(/\\/g, "/").split("/dashboard/")[1] ?? file);
            }
        }
        expect(offenders).toEqual([]);
    });
});

describe("the header's search", () => {
    it("sits with the controls below the width where it is a field, and in the middle from there", () => {
        const { container } = render(
            <AppShell
                switcher={<span>Chat</span>}
                search={<button type="button">Search</button>}
                account={<button type="button">Polar</button>}
            >
                <p>content</p>
            </AppShell>
        );
        const header = container.querySelector("header")!;
        expect(header.className).toMatch(/\bjustify-between\b/);
        const slot = container.querySelector<HTMLElement>("[data-shell-search]")!;
        const classes = slot.className.split(/\s+/);
        // Takes the slack the bar spreads between its three groups, so it is not
        // left floating halfway; the negative end margin trims the bar's gap
        // between groups to the controls' own gap (gap-1 - 0.5 = gap-0.5 below
        // tb-sm; gap-4 - 2 = gap-2 from tb-sm).
        expect(classes).toEqual(expect.arrayContaining(["ms-auto", "-me-0.5", "tb-sm:-me-2"]));
        // From tb-lg it is a field that grows and is centered, with no offset.
        expect(classes).toEqual(expect.arrayContaining(["tb-lg:ms-0", "tb-lg:me-0", "tb-lg:flex-1", "tb-lg:justify-center"]));
        const account = slot.nextElementSibling as HTMLElement;
        expect(account.className).toMatch(/(^|\s)gap-0\.5(\s|$)/);
        expect(account.className).toMatch(/(^|\s)tb-sm:gap-2(\s|$)/);
        expect(header.className).toMatch(/(^|\s)gap-1(\s|$)/);
        expect(header.className).toMatch(/(^|\s)tb-sm:gap-4(\s|$)/);
    });
});

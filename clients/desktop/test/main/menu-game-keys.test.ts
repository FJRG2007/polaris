/** While a page plays a game, the menu's shortcuts (close, reload, minimize,
 *  zoom, back) are let go, and Edit's are kept. */

import type { MenuItemConstructorOptions } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

const built: MenuItemConstructorOptions[][] = [];
vi.mock("electron", () => ({
    app: { name: "Polaris" },
    Menu: {
        buildFromTemplate: (template: MenuItemConstructorOptions[]) => (built.push(template), template),
        setApplicationMenu: () => {}
    }
}));

const actions = new Proxy({ copyDiagnosticsLabel: "Copy diagnostics" }, { get: (target, name) => (name in target ? target[name as "copyDiagnosticsLabel"] : () => {}) });

/** Every item of a menu, its submenus walked. */
function items(menu: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
    return menu.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? items(item.submenu) : [])]);
}

const named = (menu: readonly MenuItemConstructorOptions[], label: string) => menu.find((each) => each.label === label)!;

beforeEach(() => void (built.length = 0));

describe("a game on the page", () => {
    it("lets go of every shortcut but Edit's, and takes them back after", async () => {
        const { holdGameKeys, installMenu } = await import("@/main/menu");
        installMenu(actions as never);
        const free = built.at(-1)!;
        expect(items(free).some((item) => item.registerAccelerator === false)).toBe(false);

        holdGameKeys(7, true);
        const held = built.at(-1)!;
        for (const label of ["File", "View", "Window"]) {
            const submenu = named(held, label).submenu as MenuItemConstructorOptions[];
            expect(submenu.every((item) => item.registerAccelerator === false)).toBe(true);
        }
        const edit = named(held, "Edit").submenu as MenuItemConstructorOptions[];
        expect(edit.some((item) => item.registerAccelerator === false)).toBe(false);
        // The same page again changes nothing; another page keeps them let go
        holdGameKeys(7, true);
        holdGameKeys(8, true);
        holdGameKeys(7, false);
        expect(built.at(-1)).toBe(held);

        holdGameKeys(8, false);
        expect(items(built.at(-1)!).some((item) => item.registerAccelerator === false)).toBe(false);
    });
});

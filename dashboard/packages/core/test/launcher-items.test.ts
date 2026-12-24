import { describe, expect, it } from "vitest";
import {
    launcherAliasMatches,
    launcherFavorites,
    launcherItemPatchSchema,
    type LauncherItem
} from "../src/schemas/launcher-items";

const item = (href: string, extra: Partial<LauncherItem>): LauncherItem => ({
    href,
    label: href,
    favorite: false,
    position: 0,
    alias: null,
    hotkey: null,
    ...extra
});

describe("launcher items", () => {
    it("normalizes aliases and hotkeys, and refuses addresses outside Polaris", () => {
        const parsed = launcherItemPatchSchema.parse({ href: "/drive", label: "Drive", alias: "  Stand Up ", hotkey: "ctrl+shift+d" });
        expect(parsed.alias).toBe("stand-up");
        expect(parsed.hotkey).toBe("Mod+Shift+d");
        expect(launcherItemPatchSchema.safeParse({ href: "//evil.example", label: "x" }).success).toBe(false);
        expect(launcherItemPatchSchema.safeParse({ href: "/x", label: "x", alias: "no/slash" }).success).toBe(false);
        expect(launcherItemPatchSchema.safeParse({ href: "/x", label: "x", hotkey: "nonsense key" }).success).toBe(false);
    });

    it("orders favorites and ranks an exact alias before the ones it starts", () => {
        const items = [
            item("/b", { favorite: true, position: 2 }),
            item("/a", { favorite: true, position: 1 }),
            item("/long", { alias: "drive-team" }),
            item("/exact", { alias: "dr" }),
            item("/short", { alias: "dri" })
        ];
        expect(launcherFavorites(items).map((one) => one.href)).toEqual(["/a", "/b"]);
        expect(launcherAliasMatches(items, "DR").map((one) => one.href)).toEqual(["/exact", "/short", "/long"]);
        expect(launcherAliasMatches(items, "  ")).toEqual([]);
    });
});

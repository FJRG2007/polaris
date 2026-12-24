/**
 * A knob's programs are shown with their own icons: each name a plugin
 * reports (`Spotify`) is matched to the running executable it came from
 * (`C:\Apps\Spotify.exe`), whose picture is read once and kept.
 */

import { describe, expect, it, vi } from "vitest";
import { iconKey, iconPaths, ProgramIcons, readIconNames, PROGRAM_ICON_NAMES_MAX } from "@/main/plugins/program-icons";

describe("program icons", () => {
    it("compares names without case or .exe", () => {
        expect(iconKey(" Spotify.EXE ")).toBe("spotify");
        expect(iconKey("javaw")).toBe("javaw");
    });

    it("reads only strings, each once, within bounds", () => {
        expect(readIconNames("Spotify")).toEqual([]);
        expect(readIconNames(["Spotify", "spotify.exe", 4, "", " Discord ", "x".repeat(81)])).toEqual(["Spotify", "Discord"]);
        expect(readIconNames(Array.from({ length: 100 }, (_, index) => `p${index}`))).toHaveLength(PROGRAM_ICON_NAMES_MAX);
    });

    it("finds where each wanted program runs from, skipping one listed without a path", () => {
        const paths = iconPaths(new Set(["spotify", "discord", "steam"]), [
            "steam.exe",
            { name: "Spotify.exe", path: "C:\\Apps\\Spotify.exe" },
            { name: "Discord.exe", path: "C:/Users/someone/AppData/Local/Discord/app-1.0/Discord.exe" },
            { name: "Other.exe", path: "C:\\Other.exe" }
        ]);
        expect([...paths]).toEqual([
            ["spotify", "C:\\Apps\\Spotify.exe"],
            ["discord", "C:/Users/someone/AppData/Local/Discord/app-1.0/Discord.exe"]
        ]);
    });

    it("reads each icon once, keeps a failed one as none, and looks again for one not running", async () => {
        let seen: { name: string; path: string; }[] = [{ name: "Spotify.exe", path: "C:\\Apps\\Spotify.exe" }];
        const list = vi.fn(async () => seen);
        const picture = vi.fn(async (path: string) => (path.includes("Broken") ? null : `data:image/png;base64,${path.length}`));
        const icons = new ProgramIcons(list, picture);

        expect(await icons.of(["Spotify", "Discord"])).toEqual({ Spotify: "data:image/png;base64,19" });
        expect(picture).toHaveBeenCalledTimes(1);

        // Discord starts afterwards; Spotify is not read again.
        seen = [...seen, { name: "Discord.exe", path: "C:\\Discord.exe" }, { name: "Broken.exe", path: "C:\\Broken.exe" }];
        expect(await icons.of(["Spotify", "Discord", "Broken"])).toEqual({ Spotify: "data:image/png;base64,19", Discord: "data:image/png;base64,14" });
        expect(picture).toHaveBeenCalledTimes(3);

        // All known now: no list, no reads.
        list.mockClear();
        await icons.of(["Spotify", "Broken"]);
        expect(list).not.toHaveBeenCalled();
        expect(picture).toHaveBeenCalledTimes(3);
    });

    it("answers with what it has when the list cannot be read", async () => {
        const icons = new ProgramIcons(async () => Promise.reject(new Error("no shell")), async () => "data:image/png;base64,x");
        expect(await icons.of(["Spotify"])).toEqual({});
    });
});

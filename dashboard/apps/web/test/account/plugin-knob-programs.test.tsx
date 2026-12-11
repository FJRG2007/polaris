// @vitest-environment jsdom

/**
 * The programs a knob controls: the rule text read and written without losing
 * what an install already saved, and the one list that adds, excludes, searches
 * and restores them.
 */

import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginLive } from "@/lib/device-plugins-client";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useLocale: () => "en-US",
    useTranslations: () => (key: string, values?: Record<string, string | number>) => {
        const name = key.replace("plugins.replica.programs.", "");
        return values ? `${name} ${Object.values(values).join(" ")}` : name;
    }
}));
const desktop = vi.hoisted(() => ({ bridge: null as unknown }));
vi.mock("@/components/desktop-app", () => ({ useDesktopBridge: () => desktop.bridge }));

const engine = await import("@/app/(app)/account/plugins/device-programs");
const { KnobPrograms } = await import("@/app/(app)/account/plugins/knob-programs");
const { resetProgramIcons } = await import("@/lib/device-plugins-client");

afterEach(() => {
    cleanup();
    desktop.bridge = null;
    resetProgramIcons();
});

const running = [
    { name: "Spotify", playing: true, category: "music" as const },
    { name: "javaw", playing: false, category: "games" as const },
    { name: "Brave Browser", playing: false, category: "browser" as const }
];
const live = (programs?: typeof running) => ({ programs }) as unknown as PluginLive;

describe("the rules", () => {
    it("reads knob lists, overrides and unknown entries, and writes them back the same", () => {
        const text = "2: Brave Browser, Spotify; games+: javaw; games-: CurseForge; what: ever";
        const rules = engine.parseRules(text);
        expect(rules.knobs[1]).toEqual(["Brave Browser", "Spotify"]);
        expect(rules.include.games).toEqual(["javaw"]);
        expect(rules.exclude.games).toEqual(["CurseForge"]);
        expect(rules.rest).toEqual(["what: ever"]);
        expect(engine.serializeRules(rules)).toBe(
            "2: Brave Browser, Spotify; games+: javaw; games-: CurseForge; what: ever"
        );
    });

    it("keeps the first list of a knob, as the device does", () => {
        expect(engine.parseRules("1: A; 1: B").knobs[0]).toEqual(["A"]);
    });

    it("matches a program the way the device does", () => {
        expect(engine.appMatches("spotify.exe", "Spotify")).toBe(true);
        expect(engine.appMatches("Brave", "brave browser")).toBe(true);
        expect(engine.appMatches("Microsoft Edge", "Microsoft Word")).toBe(false);
        expect(engine.appMatches("", "x")).toBe(false);
    });

    it("adds to a knob once and removes it", () => {
        const scope = { kind: "knob", knob: 0 } as const;
        const once = engine.addTo(
            engine.addTo(engine.parseRules(""), scope, { name: "VLC", category: null }),
            scope,
            { name: "vlc", category: null }
        );
        expect(engine.serializeRules(once)).toBe("1: VLC");
        expect(
            engine.serializeRules(engine.removeFrom(once, scope, { name: "VLC", kind: "added" }))
        ).toBe("");
    });

    it("excludes an automatic category member and restores it", () => {
        const scope = { kind: "category", category: "games" } as const;
        const rules = engine.parseRules("");
        expect(
            engine.members(rules, running, scope).map((member) => [member.name, member.kind])
        ).toEqual([["javaw", "automatic"]]);
        const out = engine.removeFrom(rules, scope, { name: "javaw", kind: "automatic" });
        expect(engine.serializeRules(out)).toBe("games-: javaw");
        expect(
            engine.members(out, running, scope).map((member) => [member.name, member.kind])
        ).toEqual([["javaw", "excluded"]]);
        expect(engine.serializeRules(engine.restoreTo(out, scope, "javaw"))).toBe("");
    });

    it("moves a program into a category it does not belong to by itself, and out of the others", () => {
        const scope = { kind: "category", category: "games" } as const;
        const rules = engine.addTo(engine.parseRules("music+: Launcher"), scope, {
            name: "Launcher",
            category: null
        });
        expect(engine.serializeRules(rules)).toBe("games+: Launcher");
    });

    it("refuses lists past the limits", () => {
        const scope = { kind: "knob", knob: 0 } as const;
        const full = Array.from({ length: 16 }, (_, index) => `a${index}`).join(", ");
        expect(engine.fits(engine.parseRules(`1: ${full}`))).toBe(true);
        expect(
            engine.fits(
                engine.addTo(engine.parseRules(`1: ${full}`), scope, {
                    name: "extra",
                    category: null
                })
            )
        ).toBe(false);
        expect(engine.fits(engine.parseRules("1: a"), 3)).toBe(false);
    });

    it("scopes only the actions that carry programs", () => {
        expect(engine.scopeFor("apps", 2)).toEqual({ kind: "knob", knob: 2 });
        expect(engine.scopeFor("games", 0)).toEqual({ kind: "category", category: "games" });
        expect(engine.scopeFor("output", 0)).toBeNull();
        expect(engine.scopeFor("none", 0)).toBeNull();
    });

    it("strips separators and control characters from a name", () => {
        expect(engine.cleanName(" a,b;c\u0000 ")).toBe("a b c");
    });
});

describe("the list", () => {
    it("adds a running program to a knob with one click", async () => {
        const change = vi.fn();
        render(
            <KnobPrograms
                scope={{ kind: "knob", knob: 1 }}
                text=""
                live={live(running)}
                onChange={change}
            />
        );
        await userEvent.click(screen.getByRole("button", { name: "addNamed Spotify" }));
        expect(change).toHaveBeenCalledWith("2: Spotify");
    });

    it("filters by name as it is typed and says when nothing matches", async () => {
        render(
            <KnobPrograms
                scope={{ kind: "knob", knob: 1 }}
                text=""
                live={live(running)}
                onChange={() => {}}
            />
        );
        await userEvent.type(screen.getByRole("textbox", { name: "search" }), "brav");
        expect(screen.queryByText("Spotify")).toBeNull();
        expect(screen.getByText("Brave Browser")).toBeTruthy();
        await userEvent.type(screen.getByRole("textbox", { name: "search" }), "zzz");
        expect(screen.getByText("noMatch")).toBeTruthy();
        await userEvent.keyboard("{Escape}");
        expect(screen.getByText("Spotify")).toBeTruthy();
    });

    it("excludes an automatic program of a category and offers to restore it", async () => {
        const change = vi.fn();
        const { rerender } = render(
            <KnobPrograms
                scope={{ kind: "category", category: "games" }}
                text=""
                live={live(running)}
                onChange={change}
            />
        );
        await userEvent.click(screen.getByRole("button", { name: "excludeNamed javaw" }));
        expect(change).toHaveBeenCalledWith("games-: javaw");
        rerender(
            <KnobPrograms
                scope={{ kind: "category", category: "games" }}
                text="games-: javaw"
                live={live(running)}
                onChange={change}
            />
        );
        await userEvent.click(screen.getByRole("button", { name: "restoreNamed javaw" }));
        expect(change).toHaveBeenLastCalledWith("");
    });

    it("adds a program typed by name with Enter and keeps what else was saved", async () => {
        const change = vi.fn();
        render(
            <KnobPrograms
                scope={{ kind: "knob", knob: 0 }}
                text="what: ever"
                live={live([])}
                onChange={change}
            />
        );
        await userEvent.type(screen.getByRole("textbox", { name: "typed" }), "VLC{Enter}");
        expect(change).toHaveBeenCalledWith("1: VLC; what: ever");
    });

    it("refuses an addition past the limit and says so", async () => {
        const change = vi.fn();
        render(
            <KnobPrograms
                scope={{ kind: "knob", knob: 0 }}
                text="1: a"
                live={live([])}
                limit={4}
                onChange={change}
            />
        );
        await userEvent.type(screen.getByRole("textbox", { name: "typed" }), "bbbbbb{Enter}");
        expect(change).not.toHaveBeenCalled();
        expect(screen.getByRole("alert").textContent).toBe("full");
    });

    it("shows a loading state before the device reports, and the unknown state when it has no programs", () => {
        const { rerender } = render(
            <KnobPrograms
                scope={{ kind: "knob", knob: 0 }}
                text=""
                live={null}
                onChange={() => {}}
            />
        );
        expect(screen.getByLabelText("loading")).toBeTruthy();
        rerender(
            <KnobPrograms
                scope={{ kind: "knob", knob: 0 }}
                text=""
                live={live(undefined)}
                onChange={() => {}}
            />
        );
        expect(screen.getAllByText("unknown").length).toBeGreaterThan(0);
    });

    it("tells a saved program that is not open from one that is playing", () => {
        render(
            <KnobPrograms
                scope={{ kind: "knob", knob: 0 }}
                text="1: Spotify, Old Game"
                live={live(running)}
                onChange={() => {}}
            />
        );
        expect(screen.getByText("playing")).toBeTruthy();
        expect(screen.getByText("saved")).toBeTruthy();
    });

    it("shows a running program's own icon once the desktop app answers it, and the initial for the rest", async () => {
        const icon = "data:image/png;base64,AAAA";
        desktop.bridge = { plugins: { programIcons: vi.fn(async () => ({ Spotify: icon })) } };
        render(
            <KnobPrograms
                scope={{ kind: "knob", knob: 1 }}
                text=""
                live={live(running)}
                onChange={() => {}}
            />
        );
        const spotifyRow = screen.getByText("Spotify").closest("li")!;
        await waitFor(() =>
            expect(spotifyRow.querySelector("img")?.getAttribute("src")).toBe(icon)
        );
        const javawRow = screen.getByText("javaw").closest("li")!;
        expect(javawRow.querySelector("img")).toBeNull();
        expect(javawRow.textContent).toContain(engine.initial("javaw"));
    });

    it("shows every running program by its initial in a browser, with no desktop app to ask", () => {
        render(
            <KnobPrograms
                scope={{ kind: "knob", knob: 1 }}
                text=""
                live={live(running)}
                onChange={() => {}}
            />
        );
        const spotifyRow = screen.getByText("Spotify").closest("li")!;
        expect(spotifyRow.querySelector("img")).toBeNull();
        expect(spotifyRow.textContent).toContain(engine.initial("Spotify"));
    });
});

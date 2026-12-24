import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

/** The view's program panel rules (clients/device-plugins/hercules-stream100/any/view/programs.js). */
const folder = new URL("../../../../device-plugins/hercules-stream100/", import.meta.url);
const load = createRequire(import.meta.url);

type Rules = { knobs: string[][]; include: Record<string, string[]>; exclude: Record<string, string[]>; rest: string[]; };
type Program = { name: string; playing: boolean; category: string | null; };
type Member = { name: string; kind: string; playing: boolean; running: boolean; };

const programs = load(fileURLToPath(new URL("any/view/programs.js", folder))) as {
    RULE_CATEGORIES: string[];
    MAX_LENGTH: number;
    appMatches(app: string, program: string): boolean;
    parseRules(text: string): Rules;
    serializeRules(rules: Rules): string;
    effectiveCategory(rules: Rules, program: Program): string | null;
    zoneMembers(rules: Rules, running: Program[] | null, category: string): Member[];
    knobMembers(rules: Rules, running: Program[] | null, knob: number): Member[];
    dropOnCategory(rules: Rules, program: { name: string; category?: string | null; }, category: string): Rules;
    removeFromCategory(rules: Rules, member: { name: string; kind: string; }, category: string): Rules;
    restoreToCategory(rules: Rules, name: string, category: string): Rules;
    dropOnKnob(rules: Rules, program: { name: string; }, knob: number): Rules;
    removeFromKnob(rules: Rules, name: string, knob: number): Rules;
    fits(rules: Rules): boolean;
    initial(name: string): string;
    readPrograms(value: unknown): Program[] | null;
};

const view = load(fileURLToPath(new URL("any/view/view.js", folder))) as {
    wordsFor(locale: string): { programs: Record<string, string>; categories: Record<string, string>; };
};

const running: Program[] = [
    { name: "Spotify.exe", playing: true, category: "music" },
    { name: "Discord.exe", playing: false, category: "calls" },
    { name: "javaw.exe", playing: false, category: "other" }
];

describe("the Hercules program panel", () => {
    it("reads and writes the programs setting the way the device does, keeping what it does not know", () => {
        const rules = programs.parseRules("2: Spotify, VLC; games+: javaw\nmusic-: Spotify; 2: Ignored; custom: kept");
        expect(rules.knobs[1]).toEqual(["Spotify", "VLC"]);
        expect(rules.include.games).toEqual(["javaw"]);
        expect(rules.exclude.music).toEqual(["Spotify"]);
        expect(rules.rest).toEqual(["custom: kept"]);
        expect(programs.serializeRules(rules)).toBe("2: Spotify, VLC; music-: Spotify; games+: javaw; custom: kept");
        expect(programs.serializeRules(programs.parseRules(""))).toBe("");
    });

    it("matches program names as the device does", () => {
        expect(programs.appMatches("Spotify", "Spotify.exe")).toBe(true);
        expect(programs.appMatches("C:\\Apps\\discord.exe", "Discord")).toBe(true);
        expect(programs.appMatches("Chrome", "chromedriver.exe")).toBe(true);
        expect(programs.appMatches("Microsoft Teams", "msedge.exe")).toBe(false);
        expect(programs.appMatches("vlc", "spotify")).toBe(false);
        expect(programs.appMatches("", "spotify")).toBe(false);
    });

    it("shows a category's added, automatic and excluded programs", () => {
        const rules = programs.parseRules("music+: Winamp; music-: Discord");
        expect(programs.zoneMembers(rules, running, "music")).toEqual([
            { name: "Winamp", kind: "added", playing: false, running: false },
            { name: "Spotify.exe", kind: "automatic", playing: true, running: true },
            { name: "Discord", kind: "excluded", playing: false, running: true }
        ]);
        expect(programs.zoneMembers(programs.parseRules("calls-: Discord"), running, "other").map((member) => member.name)).toEqual(["Discord.exe", "javaw.exe"]);
        expect(programs.zoneMembers(programs.parseRules(""), null, "music")).toEqual([]);
    });

    it("puts a dropped program in a category by hand only when the device would not", () => {
        const empty = programs.parseRules("");
        expect(programs.serializeRules(programs.dropOnCategory(empty, running[0]!, "music"))).toBe("");
        const moved = programs.dropOnCategory(programs.parseRules("music+: javaw"), running[2]!, "games");
        expect(programs.serializeRules(moved)).toBe("games+: javaw.exe");
        expect(programs.effectiveCategory(moved, running[2]!)).toBe("games");
        const back = programs.dropOnCategory(programs.parseRules("music-: Spotify"), running[0]!, "music");
        expect(programs.serializeRules(back)).toBe("");
    });

    it("takes a program out, excluding an automatic one, and restores it", () => {
        const added = programs.parseRules("games+: javaw");
        expect(programs.serializeRules(programs.removeFromCategory(added, { name: "javaw", kind: "added" }, "games"))).toBe("");
        const excluded = programs.removeFromCategory(programs.parseRules(""), { name: "Spotify.exe", kind: "automatic" }, "music");
        expect(programs.serializeRules(excluded)).toBe("music-: Spotify.exe");
        expect(programs.effectiveCategory(excluded, running[0]!)).toBe("other");
        expect(programs.serializeRules(programs.restoreToCategory(excluded, "spotify.exe", "music"))).toBe("");
    });

    it("adds to and removes from a knob's own list without duplicates", () => {
        let rules = programs.dropOnKnob(programs.parseRules(""), { name: "Spotify.exe" }, 0);
        rules = programs.dropOnKnob(rules, { name: "spotify.exe" }, 0);
        expect(programs.serializeRules(rules)).toBe("1: Spotify.exe");
        expect(programs.knobMembers(rules, running, 0)).toEqual([{ name: "Spotify.exe", kind: "added", playing: true, running: true }]);
        expect(programs.serializeRules(programs.removeFromKnob(rules, "SPOTIFY.EXE", 0))).toBe("");
        expect(programs.serializeRules(programs.dropOnKnob(rules, { name: "a; b" }, 0))).toBe("1: Spotify.exe, a  b");
    });

    it("refuses rules that would not fit the setting", () => {
        expect(programs.fits(programs.parseRules("1: Spotify"))).toBe(true);
        const long = programs.parseRules(`1: ${Array.from({ length: 16 }, (_, index) => `LongProgramName${index}`).join(", ")}`);
        expect(programs.serializeRules(long).length).toBeGreaterThan(programs.MAX_LENGTH);
        expect(programs.fits(long)).toBe(false);
    });

    it("reads programs.look's answer defensively", () => {
        expect(programs.readPrograms(null)).toBeNull();
        expect(programs.readPrograms([{ name: "b.exe" }, { name: "A.exe", playing: true, category: "music" }, { name: "B.EXE" }, { name: 3 }, null, { name: "x", category: "nope" }])).toEqual([
            { name: "A.exe", playing: true, category: "music" },
            { name: "b.exe", playing: false, category: null },
            { name: "x", playing: false, category: null }
        ]);
        expect(programs.initial("7zip")).toBe("7");
        expect(programs.initial("--")).toBe("?");
    });

    it("has every panel text in English and Spanish, the Spanish no longer than the room it has", () => {
        const en = view.wordsFor("en-US");
        const es = view.wordsFor("es-ES");
        expect(Object.keys(es.programs).sort()).toEqual(Object.keys(en.programs).sort());
        for (const [key, text] of Object.entries(en.programs)) {
            const room = text.length + Math.max(3, Math.ceil(text.length * 0.25));
            expect(es.programs[key]!.length, key).toBeLessThanOrEqual(room);
        }
        for (const category of programs.RULE_CATEGORIES) expect(en.categories[category]).toBeTruthy();
        expect(en.categories.apps).toBeTruthy();
    });
});

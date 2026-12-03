import { describe, expect, it } from "vitest";
import * as core from "../src/index";

const NOW = new Date(2026, 11, 2, 9, 5, 7);

describe("placeholders", () => {
    it("percent-encodes argument values in a link, and not with raw", () => {
        const link = "https://github.com/search?q={argument name=\"term\"}&raw={argument name=\"path\" | raw}";
        const filled = core.fillTemplate(link, { now: NOW, arguments: { term: "a&b c", path: "x/y" } }, "link");
        expect(filled.text).toBe("https://github.com/search?q=a%26b%20c&raw=x/y");
    });

    it("reads {query} as an argument named query, and shares one value per name", () => {
        expect(core.templateArguments("https://x.test/{query}/{query}")).toEqual([{ name: "query", defaultValue: null, options: [] }]);
        expect(core.fillTemplate("https://x.test/{query}/{query}", { now: NOW, arguments: { query: "a" } }, "link").text).toBe(
            "https://x.test/a/a"
        );
    });

    it("lists defaults and options, and fills a default when nothing is given", () => {
        const template = '{argument name="tone" options="happy, sad"} {argument name="sport" default="skiing"}';
        expect(core.templateArguments(template)).toEqual([
            { name: "tone", defaultValue: null, options: ["happy", "sad"] },
            { name: "sport", defaultValue: "skiing", options: [] }
        ]);
        expect(core.fillTemplate(template, { now: NOW, arguments: { tone: "sad" } }, "text").text).toBe("sad skiing");
    });

    it("chains modifiers and reads the clipboard history by offset", () => {
        const filled = core.fillTemplate("{clipboard | trim | uppercase}-{clipboard offset=1}", { now: NOW, clipboard: ["  hi ", "older"] }, "text");
        expect(filled.text).toBe("HI-older");
    });

    it("marks the cursor and leaves unknown braces alone", () => {
        const filled = core.fillTemplate("Hi {name}, {cursor}thanks", { now: NOW }, "text");
        expect(filled).toEqual({ text: "Hi {name}, thanks", cursor: 11 });
    });

    it("formats dates with offsets and patterns", () => {
        expect(core.formatDatePattern(core.applyOffset(NOW, "+1d -2h"), "yyyy-MM-dd HH:mm 'at' a")).toBe("2026-12-03 07:05 at AM");
        expect(core.fillTemplate('{date format="dd/MM/yy"}', { now: NOW }, "text").text).toBe("02/12/26");
        expect(core.fillTemplate("{uuid}", { now: NOW, uuid: () => "id-1" }, "text").text).toBe("id-1");
    });
});

describe("quicklinks", () => {
    it("takes web and mail addresses only, with the scheme written before any placeholder", () => {
        expect(core.quicklinkInputSchema.safeParse({ name: "GH", link: "https://github.com/search?q={query}" }).success).toBe(true);
        expect(core.quicklinkInputSchema.safeParse({ name: "Mail", link: "mailto:{argument}" }).success).toBe(true);
        expect(core.quicklinkInputSchema.safeParse({ name: "X", link: "{query}" }).success).toBe(false);
        expect(core.quicklinkInputSchema.safeParse({ name: "X", link: "javascript:alert(1)" }).success).toBe(false);
        expect(core.quicklinkInputSchema.safeParse({ name: "X", link: "file:///etc/passwd" }).success).toBe(false);
        expect(core.quicklinkInputSchema.safeParse({ name: "X", link: "https://{query}" }).success).toBe(false);
        expect(
            core.quicklinkInputSchema.safeParse({ name: "X", link: "https://x.test/{argument name=\"a\"}{argument name=\"b\"}{argument name=\"c\"}{argument name=\"d\"}" })
                .success
        ).toBe(false);
    });

    it("refuses a filled link that is no longer a web address", () => {
        expect(core.quicklinkUrl("https://x.test/?q={query}", { now: NOW, arguments: { query: "é" } })).toBe("https://x.test/?q=%C3%A9");
        expect(core.quicklinkHost("https://Docs.Example.com/{query}")).toBe("docs.example.com");
    });

    const link = (name: string, alias: string | null = null): core.Quicklink => ({
        id: name,
        name,
        link: "https://x.test/{query}",
        icon: null,
        openWith: "default",
        alias,
        orgId: null,
        orgName: null,
        editable: true
    });

    it("matches an alias first with the rest as the argument, then names", () => {
        const all = [link("GitHub Search"), link("Google", "g"), link("My GitHub")];
        expect(core.matchQuicklinks(all, "g polaris").map((match) => [match.quicklink.name, match.rest])).toEqual([["Google", "polaris"]]);
        expect(core.matchQuicklinks(all, "git").map((match) => match.quicklink.name)).toEqual(["GitHub Search", "My GitHub"]);
        expect(core.matchQuicklinks(all, "google maps")).toEqual([{ quicklink: all[1], rest: "maps", byAlias: false }]);
    });

    it("reads a Raycast export and writes one back", () => {
        const read = core.readQuicklinkFile([
            { name: "Search", link: "https://x.test/{query}", iconName: "MagnifyingGlass", openWith: "Google Chrome" },
            { name: "Bad", link: "javascript:1" },
            { name: "Aliased", link: "https://y.test", alias: "!!" },
            "nonsense"
        ]);
        expect(read?.rejected).toBe(2);
        expect(read?.entries.map((entry) => [entry.name, entry.openWith, entry.alias])).toEqual([
            ["Search", "chrome", null],
            ["Aliased", "default", null]
        ]);
        expect(core.readQuicklinkFile({ not: "a list" })).toBeNull();
        expect(core.quicklinkFile([{ name: "A", link: "https://a.test", icon: "code", openWith: "firefox", alias: "a" }])).toEqual([
            { name: "A", link: "https://a.test", iconName: "code", openWith: "firefox", alias: "a" }
        ]);
    });
});

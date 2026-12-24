// @vitest-environment jsdom

/**
 * Every row says what it is at its right, as Raycast's root search does
 * ("Command", "Application", "Quicklink"), so a page, an app, a program and a
 * web search that share a name are told apart at a glance.
 */

import { Compass } from "lucide-react";
import { MessagesWrapper } from "../setup/i18n";
import { searchScope } from "@/lib/search/scopes";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ClockRow, CommandRow, EntryRow, HostResultRow, entryKind, hostKind } from "@/components/search-rows";

afterEach(cleanup);

const row = { id: "row", selected: false, onSelect: () => undefined, onHover: () => undefined };
const entry = (id: string) => ({ id, label: "Deploy", group: "Apps", href: "/apps/deploy", icon: Compass });
const kind = () => screen.getByTestId("search-row-kind").textContent;

describe("the kind at the right of a row", () => {
    it.each([
        ["app:deploy", "app"],
        ["section:/settings", "page"],
        ["launcher:hospitality:/x", "command"],
        ["plugin:obs", "plugin"],
        ["project:abc", "project"],
        ["database:db1", "database"],
        ["tour:intro", null]
    ])("reads %s as %s", (id, expected) => {
        expect(entryKind({ id })).toBe(expected);
    });

    it("names a host's rows the way Raycast does", () => {
        expect(hostKind({ kind: "app", game: false })).toBe("application");
        expect(hostKind({ kind: "app", game: true })).toBe("game");
        expect(hostKind({ kind: "system" })).toBe("command");
        expect(hostKind({ kind: "web" })).toBe("quicklink");
        expect(hostKind({ kind: "url" })).toBe("link");
        expect(hostKind({ kind: "answer" })).toBeNull();
    });

    it("draws it on pages, apps, commands, programs and web searches", () => {
        render(<EntryRow {...row} entry={entry("section:/drive")} />, { wrapper: MessagesWrapper });
        expect(kind()).toBe("Page");
        cleanup();
        render(<EntryRow {...row} entry={entry("app:deploy")} />, { wrapper: MessagesWrapper });
        expect(kind()).toBe("App");
        cleanup();
        render(<CommandRow {...row} scope={searchScope("tasks")} />, { wrapper: MessagesWrapper });
        expect(kind()).toBe("Command");
        cleanup();
        render(<ClockRow {...row} text="Start a 10 min timer" command={{ kind: "timer", durationMs: 600_000, label: null }} />, { wrapper: MessagesWrapper });
        expect(kind()).toBe("Command");
        cleanup();
        render(<HostResultRow {...row} query="steam" row={{ id: "1", kind: "app", title: "Steam", subtitle: "" }} />, { wrapper: MessagesWrapper });
        expect(kind()).toBe("Application");
        cleanup();
        render(<HostResultRow {...row} query="steam" row={{ id: "2", kind: "web", title: "", subtitle: "" }} />, { wrapper: MessagesWrapper });
        expect(kind()).toBe("Quicklink");
    });

    it("leaves a row with nothing to say without a label", () => {
        render(<EntryRow {...row} entry={entry("tour:intro")} />, { wrapper: MessagesWrapper });
        expect(screen.queryByTestId("search-row-kind")).toBeNull();
    });
});

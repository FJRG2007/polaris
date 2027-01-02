// @vitest-environment jsdom
/** Two devices changing one layout: the later save is told, and adds only what
 *  was done there. */

import * as bench from "@/lib/polar/workbench/layout";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LayoutKeeper, layoutKeeper, type StoredLayout } from "@/lib/polar/workbench/layout-keeper";

const ID: Record<string, string> = {};
const id = (name: string) =>
    (ID[name] ??=
        `00000000-0000-4000-8000-${String(Object.keys(ID).length + 1).padStart(12, "0")}`);
const open = (name: string) => (layout: bench.WorkbenchLayout) =>
    bench.openTab(layout, { kind: "chat", threadId: id(name), title: name } as never);
const tabs = (layout: bench.WorkbenchLayout) =>
    layout.groups
        .flatMap((group) => group.tabs)
        .map((tab) => Object.keys(ID).find((name) => JSON.stringify(tab).includes(ID[name]!)))
        .sort();

/** The server: one row, as the route answers for it. */
const server = { stored: null as unknown as StoredLayout, puts: 0, down: false };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(server, {
        stored: { layout: open("first")(bench.emptyLayout()), revision: 1 },
        puts: 0,
        down: false
    });
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
        server.puts += 1;
        if (server.down) return reply(503, {});
        const sent = JSON.parse(init.body) as StoredLayout;
        if (sent.revision !== server.stored.revision)
            return reply(409, { error: "stale", ...server.stored });
        server.stored = { layout: sent.layout, revision: sent.revision + 1 };
        return reply(200, { revision: server.stored.revision });
    });
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});
const settle = () => vi.advanceTimersByTimeAsync(5000);

describe("the layout on two devices", () => {
    it("keeps what both did", async () => {
        const laptop = new LayoutKeeper("u", server.stored, true);
        const desktop = new LayoutKeeper("u", server.stored, true);
        laptop.change(open("laptop"));
        await settle();
        desktop.change(open("desktop"));
        await settle();
        expect(tabs(server.stored.layout)).toEqual(["desktop", "first", "laptop"]);
        expect(tabs(desktop.layout())).toEqual(["desktop", "first", "laptop"]);
    });

    it("does not bring back a tab the other one closed", async () => {
        const laptop = new LayoutKeeper("u", server.stored, true);
        const desktop = new LayoutKeeper("u", server.stored, true);
        const [first] = server.stored.layout.groups.flatMap((group) => group.tabs);
        laptop.change((layout) => bench.closeTabs(layout, [first!.id]));
        await settle();
        desktop.change(open("desktop"));
        await settle();
        expect(tabs(server.stored.layout)).toEqual(["desktop"]);
    });

    it("leaves each screen on the tab it is looking at", async () => {
        const phone = new LayoutKeeper("u", server.stored, true);
        phone.change(open("phone"));
        await settle();
        const desktop = new LayoutKeeper("u", { ...server.stored, revision: 1 }, true);
        desktop.change(open("first"));
        const watched = desktop.layout().recent[0];
        phone.change(open("another"));
        await settle();
        desktop.change((layout) => bench.openTab(layout, { kind: "new", mode: "chat" }, { background: true }));
        await settle();
        expect(tabs(desktop.layout())).toContain("another");
        expect(desktop.layout().recent[0]).toBe(watched);
        expect(desktop.layout().groups[0]!.active).toBe(watched);
    });

    it("goes on from the page before, whose save is still on its way", async () => {
        const read = server.stored;
        const before = new LayoutKeeper("u", read, true);
        before.change(open("opened last"));
        before.leave();
        const after = new LayoutKeeper("u", read, true);
        after.resume();
        expect(tabs(after.layout())).toEqual(["first", "opened last"]);
        await settle();
        after.change(open("next"));
        await settle();
        expect(tabs(server.stored.layout)).toEqual(["first", "next", "opened last"]);
        // Somebody else signed in on this browser starts from their own.
        before.leave();
        const other = new LayoutKeeper("other", read, true);
        other.resume();
        expect(tabs(other.layout())).toEqual(["first"]);
    });

    it("never stores a change nobody made", async () => {
        const keeper = new LayoutKeeper("u", server.stored, true);
        keeper.change(open("title"), { minor: true });
        await settle();
        expect(tabs(keeper.layout())).toContain("title");
        expect(server.puts).toBe(0);
    });

    it("stores what was done while the server was away once it is back", async () => {
        const keeper = new LayoutKeeper("u", server.stored, true);
        server.down = true;
        keeper.change(open("a"));
        await settle();
        server.down = false;
        keeper.change(open("b"));
        await settle();
        expect(tabs(server.stored.layout)).toEqual(["a", "b", "first"]);
    });

    it("stores nothing for somebody only looking, and never mixes two people", async () => {
        const looking = layoutKeeper("u", server.stored, false);
        looking.change(open("mine"));
        await settle();
        expect(server.puts).toBe(0);
        const mine = layoutKeeper("u", server.stored, true);
        expect(layoutKeeper("u", server.stored, true)).toBe(mine);
        expect(layoutKeeper("other", server.stored, true)).not.toBe(mine);
    });
});

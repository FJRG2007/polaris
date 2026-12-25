/** A show from send to end: offered to its TV, taken once, controlled, and ended. */

import { describe, expect, it } from "vitest";
import {
    OPEN_WITHIN_MS,
    OWNER_QUIET_MS,
    ShowRegistry,
    showCommands,
    TV_QUIET_MS,
    type Show,
    type ShowContent
} from "@/lib/tv/show/shows";

const VIDEO: ShowContent = {
    kind: "file",
    media: "video",
    source: { kind: "upload", id: "upload-1" }
};

function setup() {
    const ended: Show[] = [];
    const shows = new ShowRegistry((show) => void ended.push(show));
    const create = (content: ShowContent = VIDEO, keyId = "tv-1", userId = "owner", now = 0) =>
        shows.create({ userId, keyId, tvName: "Living room", title: "Clip", content }, now)!;
    return { shows, ended, create };
}

describe("a show", () => {
    it("is offered only to its own TV, and not again at once", () => {
        const { shows, create } = setup();
        const show = create();
        expect(shows.offer("tv-2", 100)).toBeNull();
        expect(shows.offer("tv-1", 20_000)).toBe(show);
        expect(shows.offer("tv-1", 20_001)).toBeNull();
    });

    it("releases a waiting TV as soon as something is put up for it", async () => {
        const { shows, create } = setup();
        const waited = shows.wait("tv-1", 60_000);
        create();
        await waited;
    });

    it("stops waiting when the TV hangs up", async () => {
        const { shows } = setup();
        const abort = new AbortController();
        const waited = shows.wait("tv-1", 60_000, abort.signal);
        abort.abort();
        await waited;
    });

    it("is taken once, and only by its own TV", () => {
        const { shows, create } = setup();
        const show = create();
        expect(shows.claim(show.id, "tv-2", 10)).toBeNull();
        expect(shows.claim(show.id, "tv-1", 10)).toBe(show);
        expect(shows.claim(show.id, "tv-1", 11)).toBeNull();
    });

    it("fails when the TV never opens it", () => {
        const { shows, ended, create } = setup();
        const show = create();
        shows.sweep(OPEN_WITHIN_MS + 1);
        expect(show.reason).toBe("notOpened");
        expect(show.state.phase).toBe("failed");
        expect(ended).toEqual([show]);
    });

    it("fails when the TV's page stops checking in", () => {
        const { shows, create } = setup();
        const show = create();
        shows.claim(show.id, "tv-1", 0);
        shows.sweep(TV_QUIET_MS + 1);
        expect(show.reason).toBe("lost");
    });

    it("hands the TV what was asked until it says it has it", () => {
        const { shows, create } = setup();
        const show = create();
        shows.claim(show.id, "tv-1", 0);
        const report = { phase: "playing", position: 3, duration: 60 } as const;
        shows.sync(show.id, "tv-1", { ack: 0, report }, 1_000);
        expect(shows.send(show, { command: "seek", to: 500 }, 1_100)).toBe(true);
        const first = shows.sync(show.id, "tv-1", { ack: 0, report: null }, 2_000);
        expect(first.commands).toEqual([{ seq: 1, command: { command: "seek", to: 59 } }]);
        const after = shows.sync(show.id, "tv-1", { ack: 1, report: null }, 3_000);
        expect(after.commands).toEqual([]);
    });

    it("ends when stopped, and tells the TV's page", () => {
        const { shows, ended, create } = setup();
        const show = create();
        shows.claim(show.id, "tv-1", 0);
        expect(shows.send(show, { command: "stop" }, 100)).toBe(true);
        expect(shows.sync(show.id, "tv-1", { ack: 0, report: null }, 200).ended).toBe(true);
        expect(ended).toEqual([show]);
    });

    it("replaces what that TV had", () => {
        const { create } = setup();
        const first = create();
        const second = create();
        expect(first.state.phase).toBe("ended");
        expect(second.state.phase).toBe("connecting");
    });

    it("cannot be closed or checked into by another TV", () => {
        const { shows, create } = setup();
        const show = create();
        shows.claim(show.id, "tv-1", 0);
        shows.close(show.id, "tv-2", false, 10);
        expect(shows.sync(show.id, "tv-2", { ack: 0, report: null }, 20).ended).toBe(true);
        expect(show.endedAt).toBeNull();
    });

    it("keeps a shared screen only while its sender is there", () => {
        const { shows, create } = setup();
        const show = create({ kind: "screen" });
        shows.claim(show.id, "tv-1", 0);
        show.tvSeenAt = OWNER_QUIET_MS;
        shows.sweep(OWNER_QUIET_MS + 1);
        expect(show.state.phase).toBe("ended");
    });

    it("offers the controls that mean something", () => {
        const { shows, create } = setup();
        const pdf = create({ kind: "file", media: "pdf", source: { kind: "upload", id: "a" } });
        expect(showCommands(pdf)).toEqual(["stop"]);
        shows.claim(pdf.id, "tv-1", 0);
        expect(showCommands(pdf)).toEqual(["previous", "next", "stop"]);
        expect(shows.send(pdf, { command: "pause" }, 1)).toBe(false);
        expect(showCommands(create({ kind: "screen" }, "tv-2"))).toEqual(["stop"]);
    });

    it("limits how many one person has up", () => {
        const { shows, create } = setup();
        for (let tv = 0; tv < 6; tv++) create(VIDEO, `tv-${tv}`);
        const extra = { userId: "owner", keyId: "tv-9", tvName: "TV", title: "t", content: VIDEO };
        expect(shows.create(extra, 1)).toBeNull();
    });
});

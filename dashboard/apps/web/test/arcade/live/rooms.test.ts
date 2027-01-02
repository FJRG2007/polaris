import * as rooms from "../../../../arcade/src/lib/live/rooms";
import type { Frame } from "../../../../arcade/src/lib/live/game";
import { inputSchema } from "../../../../arcade/src/lib/live/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseLiveOptions } from "../../../../arcade/src/lib/live/options";

const RULES = parseLiveOptions("tidepool", { bots: 0 })!;

function open(ownerId = "owner") {
    const made = rooms.createRoom({ kind: "tidepool", ownerId, rules: RULES });
    if (typeof made === "string") throw new Error(made);
    return made;
}

function seat(code: string, userId: string) {
    const joined = rooms.joinRoom(code, userId, userId);
    if (typeof joined === "string") throw new Error(joined);
    return joined.token;
}

function watch(code: string, token: string, ready = () => true) {
    const frames: Frame[] = [];
    const ended = vi.fn();
    const stop = rooms.watchRoom(code, { token, ready, send: (frame) => frames.push(frame), end: ended });
    return { frames, ended, stop };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    rooms.closeAllRooms();
    vi.useRealTimers();
});

describe("what a screen may send", () => {
    const token = "a".repeat(32);
    it("refuses places, speeds past one and anything unknown", () => {
        expect(inputSchema.safeParse({ token, seq: 1, x: 1, y: -1, split: true }).success).toBe(true);
        for (const bad of [{ x: 4 }, { y: Infinity }, { dir: 7 }, { mass: 999 }, { px: 0 }])
            expect(inputSchema.safeParse({ token, seq: 1, ...bad }).success).toBe(false);
    });

    it("refuses rules that are not offered or out of bounds", () => {
        expect(parseLiveOptions("tidepool", { bots: 500 })).toBeNull();
        expect(parseLiveOptions("tidepool", { speed: 9 })).toBeNull();
        expect(parseLiveOptions("fireflies", { maze: "other" })).toBeNull();
    });
});

describe("a room", () => {
    it("ticks twenty times a second and keeps one seat an account", () => {
        const { code } = open();
        const token = seat(code, "owner");
        expect(seat(code, "owner")).toBe(token);
        const { frames } = watch(code, token);
        vi.advanceTimersByTime(1000);
        expect(frames.length).toBeGreaterThanOrEqual(19);
        expect(frames.length).toBeLessThanOrEqual(22);
        expect(frames[0]).toMatchObject({ full: true });
    });

    it("skips the frames of a connection that is behind", () => {
        const { code } = open();
        const { frames } = watch(code, seat(code, "owner"), () => false);
        vi.advanceTimersByTime(1000);
        expect(frames).toHaveLength(1);
    });

    it("limits how fast one seat may send and ignores what arrives late", () => {
        const { code } = open();
        const token = seat(code, "owner");
        const results = Array.from({ length: 50 }, (_, seq) =>
            rooms.inputRoom(code, token, seq, { x: 1, y: 0 })
        );
        expect(results.filter((each) => each === "ok")).toHaveLength(40);
        expect(results.at(-1)).toBe("limited");
        expect(rooms.inputRoom(code, "b".repeat(32), 99, { x: 1 })).toBe("missing");
    });

    it("lets its screen watch but never steer", () => {
        const { code, screen } = open();
        expect(watch(code, screen).frames).toHaveLength(1);
        expect(rooms.inputRoom(code, screen, 1, { x: 1 })).toBe("missing");
        expect(rooms.hostsRoom(code, screen, "owner")).toBe("tidepool");
        expect(rooms.hostsRoom(code, screen, "stranger")).toBeNull();
    });

    it("is bounded: fifty people, two rooms an owner, forty in all", () => {
        const { code } = open();
        for (let at = 0; at < 50; at++) seat(code, `u${at}`);
        expect(rooms.joinRoom(code, "late", "late")).toBe("full");
        watch(code, seat(code, "u0"));
        const other = open();
        watch(other.code, seat(other.code, "owner"));
        expect(rooms.createRoom({ kind: "tidepool", ownerId: "owner", rules: RULES })).toBe("limited");
        for (let at = 0; at < 38; at++) open(`o${at}`);
        expect(rooms.createRoom({ kind: "tidepool", ownerId: "z", rules: RULES })).toBe("full");
    });

    it("drops a seat whose screen left, then the room nobody watches", () => {
        const { code } = open();
        const token = seat(code, "owner");
        const guest = seat(code, "guest");
        const host = watch(code, token);
        vi.advanceTimersByTime(rooms.SEAT_GONE_MS + 2000);
        expect(rooms.inputRoom(code, guest, 1, { x: 1 })).toBe("missing");
        host.stop!();
        vi.advanceTimersByTime(rooms.EMPTY_MS + 1000);
        expect(rooms.liveRoom(code)).toBeNull();
    });

    it("gives a classic maze back to whoever left it idle", () => {
        const rules = parseLiveOptions("fireflies", {})!;
        const made = rooms.createRoom({ kind: "fireflies", ownerId: "owner", rules });
        if (typeof made === "string") throw new Error(made);
        watch(made.code, made.screen);
        seat(made.code, "owner");
        vi.advanceTimersByTime(rooms.SEAT_GONE_MS + 2000);
        expect(typeof rooms.joinRoom(made.code, "next", "next")).toBe("object");
    });

    it("ends when its owner leaves, and tells the screens", () => {
        const { code } = open();
        const token = seat(code, "owner");
        const guest = watch(code, seat(code, "guest"));
        expect(rooms.leaveRoom(code, token)).toBe(true);
        expect(guest.ended).toHaveBeenCalled();
        expect(rooms.liveRoom(code)).toBeNull();
    });
});

describe("a dropped screen in a room", () => {
    it("is named with its time left to the others, and keeps its seat meanwhile", () => {
        const { code } = open();
        const host = watch(code, seat(code, "owner"));
        const token = seat(code, "guest");
        vi.advanceTimersByTime(10_000);
        expect(host.frames.at(-1)).toMatchObject({ away: [{ name: "guest" }] });
        expect(seat(code, "guest")).toBe(token);
        watch(code, token);
        vi.advanceTimersByTime(2000);
        expect(host.frames.at(-1)).not.toHaveProperty("away");
    });
});

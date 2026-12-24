/** The cast session state machine, and the grant a TV is handed. */

import { describe, expect, it } from "vitest";
import { pickLocalAddress, sweepTargets } from "@/lib/cast/discovery";
import { castSourceSchema, internalPath, mediaFileName, signGrant, verifyGrant, type CastGrant } from "@/lib/cast/grant";
import { allowedCommands, initialCastState, isOver, reduceCast, seekTarget, type CastEvent } from "@/lib/cast/cast-session";

const run = (...events: CastEvent[]) => events.reduce(reduceCast, initialCastState());

describe("cast session", () => {
    it("goes connecting, loading, playing, paused", () => {
        expect(run({ type: "connected" }).phase).toBe("loading");
        expect(run({ type: "connected" }, { type: "status", player: "playing", position: 3, duration: 60 })).toMatchObject({ phase: "playing", position: 3, duration: 60 });
        expect(run({ type: "connected" }, { type: "status", player: "playing" }, { type: "status", player: "paused" }).phase).toBe("paused");
    });

    it("does not read the player's idle before it starts as the end", () => {
        const state = run({ type: "connected" }, { type: "status", player: "idle" });
        expect(state.phase).toBe("loading");
    });

    it("ends when the picture finishes and then ignores everything", () => {
        const done = run({ type: "connected" }, { type: "status", player: "playing" }, { type: "status", player: "idle", finished: true });
        expect(done.phase).toBe("ended");
        expect(reduceCast(done, { type: "status", player: "playing" })).toBe(done);
        expect(isOver(done)).toBe(true);
    });

    it("keeps what it last knew when a report leaves a field out", () => {
        const state = run({ type: "status", player: "playing", volume: 30, muted: false }, { type: "status", player: "paused", position: 9 });
        expect(state).toMatchObject({ volume: 30, muted: false, position: 9 });
    });

    it("records why it failed", () => {
        expect(run({ type: "failed", message: "boom" })).toMatchObject({ phase: "failed", error: "boom" });
    });

    it("offers only what means something now", () => {
        expect(allowedCommands(initialCastState())).toEqual(["stop"]);
        expect(allowedCommands(run({ type: "status", player: "playing" }))).toContain("pause");
        expect(allowedCommands(run({ type: "status", player: "playing" }))).not.toContain("play");
        expect(allowedCommands(run({ type: "status", player: "paused" }))).toContain("play");
        expect(allowedCommands(run({ type: "stopped" }))).toEqual(["stop"]);
    });

    it("clamps a seek inside the picture and refuses one on a live feed", () => {
        const known = run({ type: "status", player: "playing", duration: 100 });
        expect(seekTarget(known, 40)).toBe(40);
        expect(seekTarget(known, 500)).toBe(99);
        expect(seekTarget(known, -1)).toBeNull();
        expect(seekTarget(run({ type: "status", player: "playing" }), 5)).toBeNull();
    });
});

describe("cast grant", () => {
    const key = Buffer.from("k".repeat(32));
    const grant: CastGrant = { user: "u1", session: "s1", source: { kind: "drive", connection: "c1", path: "Movies/a b.mp4" }, until: 2_000 };

    it("verifies what it signed, before it ends", () => {
        expect(verifyGrant(signGrant(grant, key), key, 1_000)).toEqual(grant);
    });

    it("refuses an expired, forged or re-keyed token", () => {
        const token = signGrant(grant, key);
        expect(verifyGrant(token, key, 2_000)).toBeNull();
        expect(verifyGrant(token, Buffer.from("z".repeat(32)), 1_000)).toBeNull();
        const [body] = token.split(".");
        const other = Buffer.from(JSON.stringify({ ...grant, user: "admin" })).toString("base64url");
        expect(verifyGrant(`${other}.${token.split(".")[1]}`, key, 1_000)).toBeNull();
        expect(verifyGrant(`${body}.`, key, 1_000)).toBeNull();
        expect(verifyGrant("nonsense", key, 1_000)).toBeNull();
    });

    it("maps a source onto the one route that reads it", () => {
        expect(internalPath(grant.source)).toBe("/api/drive/download?c=c1&p=Movies%2Fa+b.mp4&disposition=inline");
        expect(internalPath({ kind: "app", path: "/api/things/cam%201/stream?q=sub", live: true })).toBe("/api/things/cam%201/stream?q=sub");
    });

    it("takes an app's route only as an /api path with no way out", () => {
        const ok = (path: string) => castSourceSchema.safeParse({ kind: "app", path }).success;
        expect(ok("/api/things/1/stream?q=main")).toBe(true);
        for (const bad of ["/api/../admin", "/api/a/./b", "/api/a/%2e%2e/b", "http://evil/api/x", "//evil/api/x", "/admin/x", "/api/x?a=b#c", "/api/x y", "/api/"])
            expect(ok(bad)).toBe(false);
    });

    it("refuses a path that climbs out", () => {
        expect(() => internalPath({ kind: "drive", connection: "c", path: "../../etc/passwd" })).toThrow();
    });

    it("gives the TV a plain file name", () => {
        expect(mediaFileName(grant.source, "x")).toBe("a_b.mp4");
        expect(mediaFileName({ kind: "app", path: "/api/things/1/stream", live: true }, "Front door")).toBe("Front_door.mp4");
    });
});

describe("addresses", () => {
    it("calls back on the host address in the device's network", () => {
        const host = [{ address: "10.0.0.2" }, { address: "192.168.1.5" }];
        expect(pickLocalAddress("192.168.1.40", host)).toBe("192.168.1.5");
        expect(pickLocalAddress("10.0.0.9", host)).toBe("10.0.0.2");
    });

    it("uses a leg's own network, which can be wider than a /24", () => {
        const host = [{ address: "192.168.1.5" }, { address: "10.20.0.1", cidr: "10.20.0.0/16" }];
        expect(pickLocalAddress("10.20.7.9", host)).toBe("10.20.0.1");
    });

    it("falls back to the first address and to nothing", () => {
        expect(pickLocalAddress("172.16.0.9", [{ address: "192.168.1.5" }])).toBe("192.168.1.5");
        expect(pickLocalAddress("172.16.0.9", [])).toBeNull();
    });

    it("sweeps the /24 around an address without the address itself", () => {
        const targets = sweepTargets("192.168.1.5");
        expect(targets).toHaveLength(253);
        expect(targets).not.toContain("192.168.1.5");
        expect(targets[0]).toBe("192.168.1.1");
        expect(sweepTargets("10.0.5.1", "10.0.5.0/26")).toContain("10.0.5.200");
    });
});

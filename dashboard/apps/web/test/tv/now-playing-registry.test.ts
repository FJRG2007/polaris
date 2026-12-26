import { describe, expect, it } from "vitest";
import { reportSchema, type TvSession } from "@/lib/tv/playing/schema";
import { COMMAND_TTL_MS, PLAYING_STALE_MS, PlayingRegistry } from "@/lib/tv/playing/registry";

const session: TvSession = {
    app: "com.example.video",
    appName: "Video",
    title: "A film",
    subtitle: "",
    state: "playing",
    positionMs: 10_000,
    durationMs: 60_000,
    speed: 1,
    ageMs: 1_000,
    actions: ["play", "pause", "seek"],
    artworkId: "aabbccddeeff0011"
};

function clocked() {
    const clock = { now: 1_000_000 };
    return { clock, registry: new PlayingRegistry(() => clock.now) };
}

describe("what a TV says is playing", () => {
    it("moves the position on while it plays, and stops at the end", () => {
        const { clock, registry } = clocked();
        registry.report("tv", session);
        clock.now += 4_000;
        expect(registry.read("tv")?.positionMs).toBe(15_000);
        clock.now += 55_000;
        expect(registry.read("tv")?.positionMs).toBe(60_000);
    });

    it("leaves a paused position where it is", () => {
        const { clock, registry } = clocked();
        registry.report("tv", { ...session, state: "paused" });
        clock.now += 4_000;
        expect(registry.read("tv")?.positionMs).toBe(10_000);
    });

    it("forgets a TV that stopped checking in, and one with nothing playing", () => {
        const { clock, registry } = clocked();
        registry.report("tv", session);
        clock.now += PLAYING_STALE_MS + 1;
        expect(registry.read("tv")).toBeNull();
        registry.report("tv", session);
        registry.report("tv", null);
        expect(registry.read("tv")).toBeNull();
    });

    it("asks for the picture once", () => {
        const { registry } = clocked();
        expect(registry.report("tv", session).wantArtwork).toBe(true);
        expect(registry.read("tv")?.artworkId).toBeNull();
        expect(registry.report("tv", { ...session, artwork: "QUJD" }).wantArtwork).toBe(false);
        expect(registry.report("tv", session).wantArtwork).toBe(false);
        expect(registry.artwork("tv", session.artworkId!)).toBe("QUJD");
    });

    it("hands a waiting TV the command at once, only for the app that is playing", async () => {
        const { registry } = clocked();
        registry.report("tv", session);
        const waiting = registry.collect("tv", 25_000);
        expect(registry.send("tv", { name: "pause", app: "com.other" })).toBe(false);
        expect(registry.send("tv", { name: "pause", app: session.app })).toBe(true);
        expect(await waiting).toEqual([{ name: "pause", app: session.app }]);
        expect(await registry.collect("tv", 0)).toEqual([]);
    });

    it("drops a command collected too late", async () => {
        const { clock, registry } = clocked();
        registry.report("tv", session);
        registry.send("tv", { name: "play", app: session.app });
        clock.now += COMMAND_TTL_MS + 1;
        expect(await registry.collect("tv", 0)).toEqual([]);
    });

    it("refuses a report that is not the shape a TV sends", () => {
        expect(reportSchema.safeParse({ session: null }).success).toBe(true);
        expect(reportSchema.safeParse({ session }).success).toBe(true);
        expect(reportSchema.safeParse({}).success).toBe(false);
        expect(reportSchema.safeParse({ session: { ...session, artwork: "<svg>" } }).success).toBe(
            false
        );
    });
});

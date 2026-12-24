/**
 * MyInstants in a call: the reference a play names, the clip address the room
 * is handed, and the copy this server keeps so a room of listeners is one
 * fetch from MyInstants.
 *
 * MyInstants itself is a stand-in here; nothing is fetched from the internet.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_AUTH_SECRET: "test-secret-not-real" })
}));

let fetched: string[] = [];
let size = 4;
vi.mock("@/lib/chat/myinstants-client", () => ({
    myInstants: () => ({
        sound: async ({ slug }: { slug: string }) => {
            fetched.push(slug);
            return { title: slug, sourceUrl: "", mime: "audio/mpeg", bytes: new Uint8Array(size) };
        }
    })
}));

const rules = await import("@/lib/chat/soundboard");
const { myInstantsClipUrl, readSoundTicket } = await import("@/lib/chat/soundboard-ticket");
const { myInstantsClip, forgetMyInstantsClips } = await import("@/lib/chat/myinstants-clips");

const MEETING = "0193b0f0-0000-7000-8000-0000000000e1";
const OTHER_MEETING = "0193b0f0-0000-7000-8000-0000000000e2";

beforeEach(() => {
    fetched = [];
    size = 4;
    forgetMyInstantsClips();
});

describe("a MyInstants reference", () => {
    it("names an instant by its slug, lowercased, and nothing else", () => {
        expect(rules.parseSoundRef("myinstants:Vine-Boom")).toEqual({ kind: "myinstants", slug: "vine-boom" });
        expect(rules.myInstantsRef("Vine-Boom")).toBe("myinstants:vine-boom");
        expect(rules.parseSoundRef("myinstants:")).toBeNull();
        expect(rules.parseSoundRef("myinstants:../admin")).toBeNull();
        expect(rules.parseSoundRef("myinstants:a/b")).toBeNull();
        expect(rules.soundRefSchema.safeParse(`myinstants:${"a".repeat(120)}`).success).toBe(true);
    });
});

describe("the address the room is handed", () => {
    it("is this server's copy, with a pass for this call only", () => {
        const url = myInstantsClipUrl("vine-boom", MEETING);
        expect(url).toMatch(new RegExp(`^/api/chat/myinstants/clip/vine-boom\\?m=${MEETING}&t=`));
        const ticket = new URL(url, "http://polaris.test").searchParams.get("t")!;
        expect(readSoundTicket(ticket, "myinstants:vine-boom", MEETING)).toBe(true);
        expect(readSoundTicket(ticket, "myinstants:other", MEETING)).toBe(false);
        expect(readSoundTicket(ticket, "myinstants:vine-boom", OTHER_MEETING)).toBe(false);
    });

    it("is the only address a play from the call server may carry besides a space's sound", () => {
        const play = {
            kind: "sound",
            id: "0193b0f0-0000-7000-8000-0000000000f9",
            from: "0193b0f0-0000-7000-8000-0000000000f1",
            userId: "0193b0f0-0000-7000-8000-0000000000a1",
            sound: "myinstants:vine-boom",
            name: "Vine boom",
            emoji: "",
            volume: 1,
            url: myInstantsClipUrl("vine-boom", MEETING)
        };
        expect(rules.soundPlayedSchema.safeParse(play).success).toBe(true);
        expect(
            rules.soundPlayedSchema.safeParse({ ...play, url: "https://www.myinstants.com/media/sounds/a.mp3" })
                .success
        ).toBe(false);
        expect(
            rules.soundPlayedSchema.safeParse({ ...play, url: `/api/chat/myinstants/clip/../x?m=${MEETING}&t=abcdefghijk` })
                .success
        ).toBe(false);
    });
});

describe("this server's copy", () => {
    it("is fetched once for every listener, and again once it is old", async () => {
        await Promise.all([myInstantsClip("vine-boom"), myInstantsClip("vine-boom"), myInstantsClip("vine-boom")]);
        expect(fetched).toEqual(["vine-boom"]);
        await myInstantsClip("vine-boom", Date.now() + 11 * 60 * 1000);
        expect(fetched).toEqual(["vine-boom", "vine-boom"]);
    });

    it("keeps no more than its budget, the oldest going first", async () => {
        size = 20 * 1024 * 1024;
        await myInstantsClip("first");
        await myInstantsClip("second");
        await myInstantsClip("first");
        expect(fetched).toEqual(["first", "second", "first"]);
        await myInstantsClip("first");
        expect(fetched).toHaveLength(3);
    });

    it("serves a file larger than the whole budget without keeping it", async () => {
        size = 40 * 1024 * 1024;
        await myInstantsClip("huge");
        await myInstantsClip("huge");
        expect(fetched).toEqual(["huge", "huge"]);
    });
});

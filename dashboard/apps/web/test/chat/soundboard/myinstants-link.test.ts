/**
 * MyInstants links and inputs: what a pasted link points at, the one form an
 * imported sound keeps its source in, and the search and pick schemas.
 */

import * as mi from "@/lib/chat/myinstants";
import { describe, expect, it } from "vitest";

const SPACE = "0193b0f0-0000-7000-8000-0000000000aa";

describe("a pasted MyInstants link", () => {
    it.each([
        ["https://www.myinstants.com/en/instant/faaah-63455/", "faaah-63455"],
        ["https://www.myinstants.com/es/instant/faaah-63455", "faaah-63455"],
        ["https://myinstants.com/instant/Bruh/", "bruh"],
        ["http://www.myinstants.com/en/instant/faaah-63455/?utm=x#top", "faaah-63455"],
        ["www.myinstants.com/en/instant/faaah-63455/", "faaah-63455"],
        ["  https://www.myinstants.com/pt-br/instant/vine-boom-49/  ", "vine-boom-49"]
    ])("reads an instant page %s", (raw, slug) => {
        expect(mi.parseMyInstantsLink(raw)).toEqual({ kind: "instant", slug });
    });

    it("reads a sound file and rebuilds it on the canonical host over https", () => {
        expect(mi.parseMyInstantsLink("http://myinstants.com/media/sounds/faaah.mp3")).toEqual({
            kind: "media",
            url: "https://www.myinstants.com/media/sounds/faaah.mp3"
        });
    });

    it.each([
        "https://evil.example/media/sounds/faaah.mp3",
        "https://www.myinstants.com.evil.example/en/instant/faaah-63455/",
        "https://user:pw@www.myinstants.com/media/sounds/faaah.mp3",
        "https://www.myinstants.com:8443/media/sounds/faaah.mp3",
        "ftp://www.myinstants.com/media/sounds/faaah.mp3",
        "javascript:alert(1)",
        "https://www.myinstants.com/media/sounds/faaah.wav",
        "https://www.myinstants.com/media/sounds/../../etc/passwd.mp3",
        "https://www.myinstants.com/en/search/?name=faaah",
        "https://www.myinstants.com/en/instant/",
        "faaah",
        ""
    ])("refuses %s", (raw) => {
        expect(mi.parseMyInstantsLink(raw)).toBeNull();
    });

    it("keeps an imported sound's source in one canonical form only", () => {
        expect(mi.canonicalSourceUrl("http://myinstants.com/es/instant/FAAAH-63455")).toBe(
            "https://www.myinstants.com/en/instant/faaah-63455/"
        );
        expect(mi.canonicalSourceUrl("https://example.com/")).toBeNull();
    });

    it("names a bare sound file after the file", () => {
        expect(mi.titleFromMediaUrl("https://www.myinstants.com/media/sounds/vine_boom-2.mp3")).toBe(
            "vine boom 2"
        );
    });
});

describe("the search and pick schemas", () => {
    it("normalizes the query and wants at least two letters", () => {
        const parsed = mi.myInstantsSearchSchema.safeParse({ spaceId: SPACE, q: "  vine   boom ", page: "2" });
        expect(parsed.success && parsed.data).toEqual({ spaceId: SPACE, q: "vine boom", page: 2 });
        expect(mi.myInstantsSearchSchema.safeParse({ spaceId: SPACE, q: " a " }).success).toBe(false);
        // Nothing typed is the popular list, not a refusal.
        const browse = mi.myInstantsSearchSchema.safeParse({ spaceId: SPACE, q: "   " });
        expect(browse.success && browse.data.q).toBe("");
        const bare = mi.myInstantsSearchSchema.safeParse({ spaceId: SPACE });
        expect(bare.success && bare.data.q).toBe("");
        expect(mi.myInstantsSearchSchema.safeParse({ spaceId: "nope", q: "boom" }).success).toBe(false);
        expect(mi.myInstantsSearchSchema.safeParse({ spaceId: SPACE, q: "boom", page: 99 }).success).toBe(false);
    });

    it("is asked from exactly one place: a space's settings or a call", () => {
        const MEETING = "0193b0f0-0000-7000-8000-0000000000e1";
        expect(mi.myInstantsSearchSchema.safeParse({ meetingId: MEETING, q: "boom" }).success).toBe(true);
        expect(mi.myInstantsSearchSchema.safeParse({ q: "boom" }).success).toBe(false);
        expect(mi.myInstantsSearchSchema.safeParse({ spaceId: SPACE, meetingId: MEETING, q: "boom" }).success).toBe(
            false
        );
        expect(mi.myInstantsPickSchema.safeParse({ meetingId: MEETING, slug: "vine-boom" }).success).toBe(true);
        expect(mi.myInstantsPickSchema.safeParse({ slug: "vine-boom" }).success).toBe(false);
    });

    it("takes exactly one of a slug or a MyInstants link", () => {
        expect(mi.myInstantsPickSchema.safeParse({ spaceId: SPACE, slug: "faaah-63455" }).success).toBe(true);
        expect(
            mi.myInstantsPickSchema.safeParse({
                spaceId: SPACE,
                link: "https://www.myinstants.com/media/sounds/faaah.mp3"
            }).success
        ).toBe(true);
        expect(mi.myInstantsPickSchema.safeParse({ spaceId: SPACE }).success).toBe(false);
        expect(
            mi.myInstantsPickSchema.safeParse({ spaceId: SPACE, slug: "a", link: "https://www.myinstants.com/media/sounds/a.mp3" })
                .success
        ).toBe(false);
        expect(
            mi.myInstantsPickSchema.safeParse({ spaceId: SPACE, link: "http://169.254.169.254/latest/meta-data" }).success
        ).toBe(false);
        expect(mi.myInstantsPickSchema.safeParse({ spaceId: SPACE, slug: "../admin" }).success).toBe(false);
    });

    it("keeps a source only when it is a MyInstants address, with a title", () => {
        const kept = mi.soundSourceSchema.safeParse({
            sourceUrl: "https://myinstants.com/en/instant/faaah-63455",
            sourceTitle: "  FAAAH  "
        });
        expect(kept.success && kept.data).toEqual({
            sourceUrl: "https://www.myinstants.com/en/instant/faaah-63455/",
            sourceTitle: "FAAAH"
        });
        expect(mi.soundSourceSchema.safeParse({ sourceUrl: "https://example.com/x.mp3", sourceTitle: "x" }).success).toBe(
            false
        );
        expect(
            mi.soundSourceSchema.safeParse({ sourceUrl: "https://www.myinstants.com/media/sounds/a.mp3", sourceTitle: " " })
                .success
        ).toBe(false);
    });

    it("reads one row of the API's answer, and drops one pointing elsewhere", () => {
        expect(
            mi.instantFromApi({ name: "FAAAH", slug: "faaah-63455", sound: "https://www.myinstants.com/media/sounds/faaah.mp3" })
        ).toEqual({
            result: { slug: "faaah-63455", name: "FAAAH", sourceUrl: "https://www.myinstants.com/en/instant/faaah-63455/" },
            mediaUrl: "https://www.myinstants.com/media/sounds/faaah.mp3"
        });
        expect(mi.instantFromApi({ name: "x", slug: "x", sound: "https://evil.example/media/sounds/x.mp3" })).toBeNull();
        expect(mi.instantFromApi({ name: "x" })).toBeNull();
    });
});

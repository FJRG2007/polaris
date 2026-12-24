import { describe, expect, it } from "vitest";
import { gameImage, pickImage } from "@/lib/recap/art";

describe("the pictures of a year", () => {
    it("takes the smallest artwork that is big enough, else the largest", () => {
        const at = (width: number) => ({ url: `https://example.test/${width}`, width });
        expect(pickImage([at(640), at(300), at(64)])).toBe(at(300).url);
        expect(pickImage([at(64), at(160)])).toBe(at(160).url);
    });

    it("leaves out what is not https and Last.fm's placeholder star", () => {
        expect(pickImage([{ url: "http://example.test/a" }])).toBeNull();
        expect(
            pickImage([{ url: "https://example.test/2a96cbd8b46e442fc41c2b86b821562f.png" }])
        ).toBeNull();
        expect(pickImage(undefined)).toBeNull();
    });

    it("asks this server for a game's picture by its name", () => {
        expect(gameImage("Fall Guys")).toMatch(/^\/api\/activity\/game-art\/name%3Afall%20guys\?v=/);
        expect(gameImage("???")).toBeNull();
    });
});

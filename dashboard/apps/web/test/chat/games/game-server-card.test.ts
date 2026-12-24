/**
 * The card somebody gets when they are let onto a game server: which guide it
 * shows, which games get a Join link, and that its mark is only ever a server id.
 */

import { describe, expect, it } from "vitest";
import * as card from "../../../src/lib/chat/game-server-card";
import { plainExcerpt } from "../../../src/components/rich-text/excerpt";

const SERVER = "aaaaaaaa-1111-4111-8111-111111111111";

describe("the card's mark", () => {
    it("round-trips a server id", () => {
        expect(card.gameServerIdIn(card.gameServerMark(SERVER))).toBe(SERVER);
    });

    it("is null for any other body, and for a mark that is not an id", () => {
        expect(card.gameServerIdIn("hello")).toBeNull();
        expect(card.gameServerIdIn("polaris-game-server:../admin")).toBeNull();
        expect(card.gameServerIdIn(`polaris-activity:${SERVER}`)).toBeNull();
    });
});

describe("how to join", () => {
    it("tells the two Minecraft editions apart", () => {
        expect(card.joinGuideFor("minecraft", "java")).toBe("minecraftJava");
        expect(card.joinGuideFor("minecraft", null)).toBe("minecraftJava");
        expect(card.joinGuideFor("minecraft", "bedrock")).toBe("minecraftBedrock");
    });

    it("has a guide per game and a plain one for anything else", () => {
        expect(card.joinGuideFor("fivem", null)).toBe("fivem");
        expect(card.joinGuideFor("ark", null)).toBe("ark");
        expect(card.joinGuideFor("hytale", null)).toBe("hytale");
        expect(card.joinGuideFor(null, null)).toBe("other");
    });

    it("splits an address into host and port for the games with two fields", () => {
        expect(card.splitAddress("play.example.test:19132")).toEqual({
            host: "play.example.test",
            port: "19132"
        });
        expect(card.splitAddress("play.example.test")).toEqual({
            host: "play.example.test",
            port: null
        });
    });
});

describe("the Join button", () => {
    it("opens FiveM straight on the server", () => {
        expect(card.joinLinkFor("fivem", "192.0.2.4:30120")).toBe("fivem://connect/192.0.2.4:30120");
    });

    it("is absent where the address is pasted by hand, or there is none", () => {
        expect(card.joinLinkFor("minecraft", "192.0.2.4:25565")).toBeNull();
        expect(card.joinLinkFor("fivem", null)).toBeNull();
    });

    it("builds the reader's view from what the game app read", () => {
        const view = card.cardView({
            id: SERVER,
            name: "Survival",
            game: "minecraft",
            edition: "java",
            address: "mc.example.test",
            release: "1.21.4",
            running: true
        });
        expect(view).toMatchObject({
            state: "ready",
            guide: "minecraftJava",
            joinLink: null,
            href: `/game-servers/${SERVER}`
        });
    });
});

describe("the invite's mark", () => {
    it("round-trips a server and a player, a gamertag with spaces included", () => {
        for (const player of ["demo", "Steve_01", "Big Boss 77", "76561198000000000"]) {
            expect(card.gameInviteIn(card.gameInviteMark(SERVER, player, "Join lbr"))).toEqual({
                installedAppId: SERVER,
                player
            });
        }
    });

    it("reads as its words wherever a message is shown as text", () => {
        const body = card.gameInviteMark(SERVER, "demo", "Javier added you to [lbr]. Join at lbr.example.test as demo.");
        expect(plainExcerpt(body, 400)).toBe("Javier added you to [lbr]. Join at lbr.example.test as demo.");
        expect(plainExcerpt(body, 400)).not.toContain("polaris-game-invite");
        expect(card.gameInviteIn(body)).toEqual({ installedAppId: SERVER, player: "demo" });
    });

    it("refuses to make a mark from a bad id or player", () => {
        expect(() => card.gameInviteMark("../admin", "demo")).toThrow();
        expect(() => card.gameInviteMark(SERVER, "a)b")).toThrow();
        expect(() => card.gameInviteMark(SERVER, "")).toThrow();
    });

    it("is null for any other body, or a target that is not a server and a player", () => {
        expect(card.gameInviteIn("hello")).toBeNull();
        expect(card.gameInviteIn(card.gameServerMark(SERVER))).toBeNull();
        expect(card.gameInviteIn(`[x](polaris-game-invite:${SERVER})`)).toBeNull();
        expect(card.gameInviteIn(`[x](polaris-game-invite:not-a-uuid-at-all-not-a-uuid-at-all/demo)`)).toBeNull();
        expect(card.gameInviteIn(`[x](polaris-game-invite:${SERVER}/a%2Fb)`)).toBeNull();
        expect(card.gameInviteIn(`[x](polaris-game-invite:${SERVER}/%E0%A4%A)`)).toBeNull();
        expect(card.gameInviteIn(`text [x](polaris-game-invite:${SERVER}/demo)`)).toBeNull();
        expect(card.gameInviteIn(`[x](https://example.test/${SERVER}/demo)`)).toBeNull();
    });
});

describe("the access card sent by whoever shared the server", () => {
    it("round-trips the server id, and the older bare mark is still read", () => {
        expect(card.gameServerIdIn(card.gameServerAccessMark(SERVER, "You can play on lbr now"))).toBe(SERVER);
        expect(card.gameServerIdIn(card.gameServerMark(SERVER))).toBe(SERVER);
    });

    it("reads as its words wherever a message is shown as text", () => {
        const body = card.gameServerAccessMark(SERVER, "You can play on [lbr] now");
        expect(plainExcerpt(body, 400)).toBe("You can play on [lbr] now");
        expect(plainExcerpt(body, 400)).not.toContain("polaris-game-server");
        expect(card.gameServerIdIn(body)).toBe(SERVER);
    });

    it("never has empty words, and refuses an id that is not a server", () => {
        expect(card.gameServerAccessMark(SERVER, "  ")).toBe(`[Game server](polaris-game-server:${SERVER})`);
        expect(() => card.gameServerAccessMark("../admin", "x")).toThrow();
    });

    it("is not an invite, and an access link around other text is not a card", () => {
        expect(card.gameInviteIn(card.gameServerAccessMark(SERVER, "x"))).toBeNull();
        expect(card.gameServerIdIn(`text [x](polaris-game-server:${SERVER})`)).toBeNull();
        expect(card.gameServerIdIn("[x](polaris-game-server:not-a-uuid-at-all-not-a-uuid-at-all)")).toBeNull();
    });
});

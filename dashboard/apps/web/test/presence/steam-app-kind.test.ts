/**
 * Software from a game library reads as "Using", not "Playing".
 *
 * What is pinned:
 * - Steam's PICS type decides: an Application or a Tool is software, anything
 *   else it names is a game, and an answer without a type is no answer;
 * - the override list wins before Steam is asked;
 * - an unclassified activity is a game;
 * - the store id is read back from the picture address a presence row keeps.
 */

import { describe, expect, it } from "vitest";
import * as sources from "@/lib/presence-activity/game-art-sources";

const pics = (id: string, type: unknown) => ({ data: { [id]: { common: { type } } } });

describe("what Steam says an app is", () => {
    it("reads an Application or a Tool as software", () => {
        expect(sources.steamAppKind("steam:2000001", pics("2000001", "Application"))).toBe("app");
        expect(sources.steamAppKind("steam:2000001", pics("2000001", "tool"))).toBe("app");
    });

    it("reads anything else it names as a game", () => {
        expect(sources.steamAppKind("steam:252950", pics("252950", "Game"))).toBe("game");
        expect(sources.steamAppKind("steam:252950", pics("252950", "game"))).toBe("game");
        expect(sources.steamAppKind("steam:252950", pics("252950", "Demo"))).toBe("game");
    });

    it("keeps no guess when the answer names no type", () => {
        expect(sources.steamAppKind("steam:252950", null)).toBeNull();
        expect(sources.steamAppKind("steam:252950", {})).toBeNull();
        expect(sources.steamAppKind("steam:252950", pics("252950", ""))).toBeNull();
        expect(sources.steamAppKind("steam:252950", pics("999", "Application"))).toBeNull();
    });

    it("asks only about Steam", () => {
        expect(sources.steamAppKind("name:blender", pics("blender", "Application"))).toBeNull();
    });

    it("knows the listed software without asking", () => {
        expect(sources.steamAppKind("steam:431960", null)).toBe("app");
        expect(sources.steamAppKind("steam:431960", pics("431960", "Game"))).toBe("app");
    });
});

describe("what an activity is", () => {
    it("is a game unless known to be software", () => {
        expect(sources.activityKindOf("steam:252950", null)).toBe("game");
        expect(sources.activityKindOf("steam:252950", "game")).toBe("game");
        expect(sources.activityKindOf("steam:2000001", "app")).toBe("app");
        expect(sources.activityKindOf("steam:250820", null)).toBe("app");
        expect(sources.activityKindOf(null, null)).toBe("game");
    });
});

describe("the store id behind a picture address", () => {
    it("reads back what artRoute wrote", () => {
        expect(sources.refOfArtRoute(sources.artRoute("steam:431960"))).toBe("steam:431960");
        expect(sources.refOfArtRoute("/api/activity/game-art/steam%3A252950")).toBe("steam:252950");
    });

    it("is null for any other address", () => {
        expect(sources.refOfArtRoute(null)).toBeNull();
        expect(sources.refOfArtRoute("https://i.scdn.co/image/abc")).toBeNull();
        expect(sources.refOfArtRoute("/api/activity/game-art/%E0%A4%A")).toBeNull();
    });
});

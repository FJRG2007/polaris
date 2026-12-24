/**
 * A TV the list does not name: found by its series or its brand, never guessed
 * across brands; and a connected TV answered by what its connection proves.
 */

import { describe, expect, it } from "vitest";
import { nearestTvs, ownTvAnswer, searchTvModels, TV_MODELS } from "../../src/tv-compat/index";

const tv = { name: "TV", model: null, platform: null };

describe("nearestTvs", () => {
    it("finds the same series in another size, however it is typed", () => {
        for (const typed of [" TCL 98RM7L", "98rm7l", "tcl 98-RM7L"]) {
            expect(searchTvModels(TV_MODELS, typed)).toEqual([]);
            const near = nearestTvs(TV_MODELS, typed);
            expect(near).toMatchObject({ by: "series", name: "RM7L" });
            expect(near!.models.map((one) => one.id)).toEqual(["tcl-85rm7l-google-tv"]);
        }
    });

    it("reads a size written apart from the number", () => {
        for (const typed of ["TCL 98 RM7L", '98" RM7L', "98\u201d RM7L", "98 inch RM7L"])
            expect(nearestTvs(TV_MODELS, typed)).toMatchObject({
                by: "series",
                name: "RM7L",
                models: [{ id: "tcl-85rm7l-google-tv" }]
            });
    });

    it("falls back to the brand, and to nothing", () => {
        const near = nearestTvs(TV_MODELS, "Sony ZZ9999Q");
        expect(near).toMatchObject({ by: "brand", name: "Sony" });
        expect(near!.models.every((one) => one.brand === "Sony")).toBe(true);
        expect(nearestTvs(TV_MODELS, "zzqx9000")).toBeNull();
        // The number alone does not make a TV of another brand the same one.
        expect(nearestTvs(TV_MODELS, "Sony 98RM7L")?.by).toBe("brand");
    });
});

describe("ownTvAnswer", () => {
    it("takes the system from the connection, refined by the list", () => {
        const answer = (model: string | null, platform: "android-tv" | "roku") =>
            ownTvAnswer(TV_MODELS, { ...tv, model, platform });
        expect(answer("98RM7L", "android-tv")).toMatchObject({
            tier: "full",
            platform: "google-tv"
        });
        expect(answer(null, "android-tv")).toMatchObject({ tier: "full", platform: "android-tv" });
        // A Roku stays a Roku whatever model number it shares.
        expect(answer("98RM7L", "roku")).toMatchObject({ tier: "network", platform: "roku" });
    });

    it("takes the tier and the quirks of a listed series together", () => {
        const answer = (model: string) =>
            ownTvAnswer(TV_MODELS, { ...tv, model, platform: "android-tv" });
        expect(answer("KD-65X8000C")).toMatchObject({
            tier: "network",
            quirks: ["android-too-old"]
        });
        expect(answer("Kalley 50G200")).toMatchObject({ tier: "app", quirks: ["huawei-refusal"] });
    });

    it("says nothing when neither the connection nor the list knows", () => {
        expect(ownTvAnswer(TV_MODELS, tv)).toBeNull();
        expect(ownTvAnswer(TV_MODELS, { ...tv, model: "ZZQX9000" })).toBeNull();
    });
});

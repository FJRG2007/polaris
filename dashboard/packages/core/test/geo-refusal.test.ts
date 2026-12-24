import { describe, expect, it } from "vitest";
import { geoRefusalOutcome } from "../src/geo-refusal";

const base = { existingSession: false, corroborated: true, adminWithStrongFactor: false };

describe("what a location-only refusal turns into", () => {
    it("never ends an existing session, however well corroborated", () => {
        expect(geoRefusalOutcome({ ...base, existingSession: true })).toEqual({ action: "challenge", why: "existing" });
        expect(geoRefusalOutcome({ ...base, existingSession: true, corroborated: false }).action).toBe("challenge");
    });

    it("lets a new sign-in in behind a check when the location is disputed", () => {
        expect(geoRefusalOutcome({ ...base, corroborated: false })).toEqual({ action: "challenge", why: "disputed" });
    });

    it("refuses a new sign-in only when the location is corroborated", () => {
        expect(geoRefusalOutcome(base)).toEqual({ action: "block" });
    });

    it("never shuts out an administrator holding a strong factor", () => {
        expect(geoRefusalOutcome({ ...base, adminWithStrongFactor: true })).toEqual({ action: "challenge", why: "admin" });
    });
});

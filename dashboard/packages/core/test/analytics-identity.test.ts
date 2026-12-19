import { describe, expect, it } from "vitest";
import { identifyRequestSchema, trackRequestSchema, visitBeatSchema } from "../src/schemas/analytics.js";

const site = { scopeType: "application", scopeId: "svc" } as const;

describe("identify validation", () => {
    it("accepts an id with traits and lowercases the email", () => {
        const parsed = identifyRequestSchema.parse({
            ...site,
            distinctId: " user_1 ",
            email: "Ana@Example.COM",
            traits: { plan: "pro", seats: 3, beta: true, old: null }
        });
        expect(parsed.distinctId).toBe("user_1");
        expect(parsed.email).toBe("ana@example.com");
        expect(parsed.traits).toMatchObject({ plan: "pro", old: null });
    });

    it("refuses a missing id, a bad email, long strings and too many traits", () => {
        expect(identifyRequestSchema.safeParse({ ...site }).success).toBe(false);
        expect(identifyRequestSchema.safeParse({ ...site, distinctId: "a", email: "nope" }).success).toBe(false);
        expect(identifyRequestSchema.safeParse({ ...site, distinctId: "a", traits: { x: "y".repeat(501) } }).success).toBe(false);
        const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, 1]));
        expect(identifyRequestSchema.safeParse({ ...site, distinctId: "a", traits: many }).success).toBe(false);
        const fifty = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, 1]));
        expect(identifyRequestSchema.safeParse({ ...site, distinctId: "a", traits: fifty }).success).toBe(true);
    });
});

describe("track validation", () => {
    it("needs a name and a person, and limits properties like Umami", () => {
        expect(trackRequestSchema.safeParse({ ...site, distinctId: "a", name: "signup" }).success).toBe(true);
        expect(trackRequestSchema.safeParse({ ...site, distinctId: "a" }).success).toBe(false);
        expect(trackRequestSchema.safeParse({ ...site, name: "x" }).success).toBe(false);
        expect(trackRequestSchema.safeParse({ ...site, distinctId: "a", name: "x", props: { k: "v".repeat(501) } }).success).toBe(false);
        expect(trackRequestSchema.safeParse({ ...site, distinctId: "a", name: "x", props: { k: { nested: 1 } } }).success).toBe(false);
    });
});

describe("tracker beat", () => {
    it("takes a visitor fingerprint only as dot-joined digests", () => {
        const beat = { key: "site-key-1234", type: "identify", url: "/", fp: "a1.b2.c3" };
        expect(visitBeatSchema.safeParse({ ...beat }).success).toBe(true);
        expect(visitBeatSchema.safeParse({ ...beat, fp: "<script>" }).success).toBe(false);
        expect(visitBeatSchema.safeParse({ ...beat, fp: "only-one" }).success).toBe(false);
    });
});

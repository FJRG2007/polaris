/**
 * What a TV's remote is drawn from: the keys its profile lists, and the
 * commands that are refused because the TV does not have them.
 */

import { describe, expect, it } from "vitest";
import {
    TV_BASE_KEYS,
    tvCommandIssue,
    tvCommandSchema,
    tvProfile,
    tvRemoteOf,
    type TvReading
} from "@polaris-app/places/src/lib/tv-kinds";

const reading: TvReading = { on: true, volume: null, muted: null, apps: [], app: null, playing: null };

describe("a TV's remote", () => {
    it("is what the driver said it has", () => {
        const view = tvProfile({ ...reading, keys: ["up", "ok", "guide"], text: true });
        const remote = tvRemoteOf(view);
        expect([...remote.keys].sort()).toEqual(["guide", "ok", "up"]);
        expect(remote.text).toBe(true);
    });

    it("is the basic set when nothing was said", () => {
        const remote = tvRemoteOf(tvProfile(reading));
        expect([...remote.keys]).toEqual([...TV_BASE_KEYS]);
        expect(remote.keys.has("num_1")).toBe(false);
        expect(remote.text).toBe(false);
    });

    it("refuses a key or typing the TV lacks", () => {
        const view = tvProfile({ ...reading, keys: ["up"], text: false });
        expect(tvCommandIssue(view, { action: "press", key: "up" })).toBeNull();
        expect(tvCommandIssue(view, { action: "press", key: "guide" })).not.toBeNull();
        expect(tvCommandIssue(view, { action: "press", text: "hi" })).not.toBeNull();
    });

    it("keeps typed text as typed, within its length", () => {
        expect(tvCommandSchema.parse({ action: "press", text: " a " })).toEqual({ action: "press", text: " a " });
        expect(tvCommandSchema.safeParse({ action: "press", text: "" }).success).toBe(false);
        expect(tvCommandSchema.safeParse({ action: "press", text: "x".repeat(201) }).success).toBe(false);
        expect(tvCommandSchema.safeParse({ action: "press", key: "nope" }).success).toBe(false);
    });
});

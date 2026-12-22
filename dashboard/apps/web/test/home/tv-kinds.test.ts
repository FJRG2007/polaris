/**
 * A television as a Places device: the profile it is read into, the commands it
 * accepts (a remote key, an app), what a command does to what is shown, and the
 * remote drawn from the keys its profile lists.
 */

import { blankSetting } from "@polaris-app/places/src/lib/automation-kinds";
import { ROKU_KEYS } from "@/lib/cast/roku";
import { ANDROID_KEYS } from "@/lib/cast/android-tv";
import { describe, expect, it } from "vitest";
import * as kinds from "@polaris-app/places/src/lib/device-kinds";

const reading: kinds.TvReading = {
    on: true,
    volume: { level: 23, max: 100 },
    muted: false,
    apps: ["YouTube", "Netflix", "Prime Video"],
    app: "Netflix",
    playing: null
};

describe("tv profile", () => {
    const profile = kinds.tvProfile(reading);
    const byId = (id: string) => profile.properties.find((entry) => entry.id === id);

    it("reads power as the switch", () => {
        expect(profile.power).toBe("power");
        expect(byId("power")?.value).toBe(kinds.POWER_ON);
        expect(kinds.tvProfile({ ...reading, on: false }).properties[0]?.value).toBe(
            kinds.POWER_OFF
        );
        expect(kinds.tvProfile({ ...reading, on: null }).properties[0]?.value).toBeNull();
    });

    it("lists the apps by their slug and marks the open one", () => {
        expect(byId("app")?.choices).toEqual(["youtube", "netflix", "prime_video"]);
        expect(byId("app")?.value).toBe("netflix");
        expect(
            kinds
                .tvProfile({ ...reading, app: "Some Other App" })
                .properties.find((entry) => entry.id === "app")?.value
        ).toBeNull();
    });

    it("keeps volume and mute as readings, and leaves out what the make did not say", () => {
        expect(byId("volume")).toMatchObject({ writable: false, readable: true, value: 23 });
        expect(byId("muted")?.value).toBe(false);
        const bare = kinds.tvProfile({
            on: true,
            volume: null,
            muted: null,
            apps: [],
            app: null,
            playing: null
        });
        expect(bare.properties.map((entry) => entry.id)).toEqual(["power"]);
    });

    it("clamps a volume beyond its own maximum and bounds a long title", () => {
        const odd = kinds.tvProfile({
            ...reading,
            volume: { level: 300, max: 100 },
            playing: "x".repeat(500)
        });
        expect(odd.properties.find((entry) => entry.id === "volume")?.value).toBe(100);
        expect(
            (odd.properties.find((entry) => entry.id === "playing")?.value as string).length
        ).toBe(200);
    });

    it("keeps the apps within what a profile can hold, the open one among them", () => {
        const apps = Array.from({ length: 130 }, (_, index) => `Channel ${index}`);
        const full = kinds.tvProfile({ ...reading, apps, app: "Channel 129" });
        const choices = full.properties.find((entry) => entry.id === "app")!.choices;
        expect(choices).toHaveLength(kinds.PROFILE_LIMITS.choices);
        expect(choices).toContain("channel_129");
    });

    it("reports the volume as a share", () => {
        expect(kinds.tvVolumePercent(profile)).toBe(23);
        expect(kinds.tvVolumePercent(null)).toBeNull();
    });

    it("is a profile kind, so it is stored and drawn like one", () => {
        expect(kinds.isProfileKind("tv")).toBe(true);
        expect(kinds.deviceKind("tv")).toBe("tv");
    });
});

describe("tv commands", () => {
    const profile = kinds.tvProfile(reading);

    it("accepts power, a key and an app", () => {
        for (const action of ["turn-on", "turn-off", "press", "launch"] as const) {
            expect(kinds.acceptsAction("tv", action)).toBe(true);
        }
        expect(kinds.acceptsAction("tv", "lock")).toBe(false);
        expect(kinds.acceptsAction("lock", "press")).toBe(false);
        expect(kinds.needsCommand("press")).toBe(true);
        expect(kinds.needsCommand("launch")).toBe(true);
    });

    it("reads a key command and refuses a key the remote does not have", () => {
        expect(kinds.commandFor("tv", { action: "press", key: "volume_up" })).toEqual({
            kind: "tv",
            command: { action: "press", key: "volume_up" }
        });
        expect(kinds.commandFor("tv", { action: "press", key: "self_destruct" })).toBeNull();
        expect(kinds.commandFor("tv", { action: "launch", app: "" })).toBeNull();
    });

    it("refuses an app the TV did not list, and accepts one it did in any spelling", () => {
        const refused = kinds.tvCommandIssue(profile, { action: "launch", app: "Hulu" });
        expect(refused).not.toBeNull();
        expect(kinds.tvCommandIssue(profile, { action: "launch", app: "Prime Video" })).toBeNull();
        expect(kinds.tvCommandIssue(profile, { action: "launch", app: "prime-video" })).toBeNull();
        expect(kinds.tvCommandIssue(null, { action: "launch", app: "youtube" })).not.toBeNull();
        expect(kinds.tvCommandIssue(null, { action: "press", key: "home" })).toBeNull();
    });

    it("shows the opened app at once and leaves a key press alone", () => {
        const opened = kinds.applyTv(profile, { action: "launch", app: "YouTube" });
        expect(opened.properties.find((entry) => entry.id === "app")?.value).toBe("youtube");
        expect(kinds.applyTv(profile, { action: "press", key: "home" })).toBe(profile);
        expect(kinds.applyTv(profile, { action: "launch", app: "Hulu" })).toBe(profile);
    });
});

describe("a TV's remote", () => {
    const bare: kinds.TvReading = {
        on: true,
        volume: null,
        muted: null,
        apps: [],
        app: null,
        playing: null
    };

    it("is what the driver said it has", () => {
        const view = kinds.tvProfile({ ...bare, keys: ["up", "ok", "guide"], text: true });
        const remote = kinds.tvRemoteOf(view);
        expect([...remote.keys].sort()).toEqual(["guide", "ok", "up"]);
        expect(remote.text).toBe(true);
    });

    it("is the basic set when nothing was said", () => {
        const remote = kinds.tvRemoteOf(kinds.tvProfile(bare));
        expect([...remote.keys]).toEqual([...kinds.TV_BASE_KEYS]);
        expect(remote.keys.has("num_1")).toBe(false);
        expect(remote.text).toBe(false);
    });

    it("refuses a key or typing the TV lacks", () => {
        const view = kinds.tvProfile({ ...bare, keys: ["up"], text: false });
        expect(kinds.tvCommandIssue(view, { action: "press", key: "up" })).toBeNull();
        expect(kinds.tvCommandIssue(view, { action: "press", key: "guide" })).not.toBeNull();
        expect(kinds.tvCommandIssue(view, { action: "press", text: "hi" })).not.toBeNull();
    });

    it("keeps typed text as typed, within its length", () => {
        expect(kinds.tvCommandSchema.parse({ action: "press", text: " a " })).toEqual({
            action: "press",
            text: " a "
        });
        expect(kinds.tvCommandSchema.safeParse({ action: "press", text: "" }).success).toBe(false);
        expect(
            kinds.tvCommandSchema.safeParse({ action: "press", text: "x".repeat(201) }).success
        ).toBe(false);
        expect(kinds.tvCommandSchema.safeParse({ action: "press", key: "nope" }).success).toBe(
            false
        );
    });
});

describe("tv automation steps", () => {
    it("starts a key step on home and an app step empty", () => {
        expect(blankSetting("press", null)).toEqual({ action: "press", key: "home" });
        expect(blankSetting("launch", null)).toEqual({ action: "launch", app: "" });
    });
});

describe("tv vocabulary", () => {
    it("slugs an app's name into a word", () => {
        expect(kinds.appSlug("Prime Video")).toBe("prime_video");
        expect(kinds.appSlug("  Disney+ ")).toBe("disney");
        expect(kinds.appSlug("!!!")).toBe("");
    });

    it("has a Roku key for every key a TV is assumed to have", () => {
        expect(kinds.TV_BASE_KEYS.filter((key) => !(key in ROKU_KEYS))).toEqual([]);
    });

    it("has no key that no make acts on", () => {
        expect(
            kinds.TV_KEYS.filter((key) => !(key in ROKU_KEYS) && !(key in ANDROID_KEYS))
        ).toEqual([]);
    });

    it("names every input as a key", () => {
        for (const input of kinds.TV_INPUT_KEYS) expect(kinds.TV_KEYS).toContain(input);
    });
});

/**
 * What an Android TV says is open reads as a word, never as its package name:
 * the screensaver the owner saw as "Com.google.android.apps.tv.dreamx".
 */

import { describe, expect, it } from "vitest";
import { androidPlaying } from "@/lib/cast/tv-control";

describe("androidPlaying", () => {
    it("names the system screens", () => {
        expect(androidPlaying("com.google.android.apps.tv.dreamx")).toBe("screensaver");
        expect(androidPlaying("com.google.android.tvlauncher")).toBe("home_screen");
        expect(androidPlaying("com.android.tv.settings")).toBe("settings");
    });

    it("takes the part of any other package that names the app", () => {
        expect(androidPlaying("com.spotify.tv.android")).toBe("spotify");
        expect(androidPlaying("com.plexapp.android")).toBe("plexapp");
        expect(androidPlaying("tv.twitch.android.app")).toBe("twitch");
    });

    it("says nothing when the TV said nothing", () => {
        expect(androidPlaying(null)).toBeNull();
        expect(androidPlaying("")).toBeNull();
    });
});

// @vitest-environment jsdom

/**
 * The remote's app keys: every app a TV offers wears its logo, keyed by the
 * slug its profile carries, and the Polaris key wears the Polaris mark where
 * Polaris TV runs.
 */

import "@/components/app-host/client";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { withMessages } from "../setup/i18n";
import { ANDROID_APPS } from "@/lib/cast/android-tv";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as kinds from "../../../places/src/lib/device-kinds";
import { TvRemote } from "../../../places/src/screens/devices/tv-remote";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { tvAppLogo } from "../../../places/src/screens/devices/tv-app-logos";

let placeTv: { keyId: string; name: string } | null = null;
vi.mock("@/components/cast/place-tv-buttons", () => ({ usePlaceTv: () => placeTv }));

const { PlaceTvOpenKey } = await import("@/components/cast/place-tv-open-key");

const slugs = (names: readonly string[]) =>
    kinds
        .tvProfile({
            on: true,
            volume: null,
            muted: null,
            apps: names,
            app: null,
            playing: null,
            keys: ["home"],
            text: false
        })
        .properties.find((entry) => entry.id === kinds.TV_PROPERTY.app)!.choices;

const tv = (apps: readonly string[]) =>
    ({
        id: "tv-1",
        kind: "tv",
        state: "on",
        online: true,
        controllable: true,
        profile: kinds.tvProfile({
            on: true,
            volume: null,
            muted: null,
            apps,
            app: null,
            playing: null,
            keys: ["home"],
            text: false
        })
    }) as unknown as kinds.DeviceView;

afterEach(() => {
    cleanup();
    placeTv = null;
});

describe("the logo map", () => {
    it("has a logo file for every app an Android TV is offered, bar its Settings", () => {
        for (const slug of slugs(ANDROID_APPS.map((app) => app.name))) {
            if (slug === "settings") continue;
            const logo = tvAppLogo(String(slug));
            expect(logo, String(slug)).not.toBeNull();
            expect(existsSync(join(__dirname, "../../public", logo!.src)), logo!.src).toBe(true);
        }
    });

    it("knows what Roku calls its channels, each with its file", () => {
        const names = [
            "Apple TV+",
            "Disney+",
            "HBO Max",
            "Hulu",
            "Paramount+",
            "Plex - Free Movies & TV",
            "Spotify Music",
            "The Roku Channel",
            "Tubi - Free Movies & TV"
        ];
        for (const slug of slugs(names)) {
            const logo = tvAppLogo(String(slug));
            expect(logo, String(slug)).not.toBeNull();
            expect(existsSync(join(__dirname, "../../public", logo!.src)), logo!.src).toBe(true);
        }
    });

    it("has none for a name it does not know", () => {
        expect(tvAppLogo("constructor")).toBeNull();
        expect(tvAppLogo("some_channel")).toBeNull();
    });
});

describe("the app keys", () => {
    it("draws each app as its logo, named for readers, and launches it", () => {
        const onAct = vi.fn();
        render(
            withMessages(
                <TvRemote
                    device={tv([...ANDROID_APPS.map((app) => app.name), "Some Channel"])}
                    canControl
                    onAct={onAct}
                />
            )
        );
        for (const name of ["YouTube", "Netflix", "Prime Video", "Disney+", "Spotify", "Plex"]) {
            const key = screen.getByRole("button", { name });
            expect(key.textContent).toBe("");
            expect(key.querySelector("img")?.getAttribute("src")).toMatch(/^\/logos\/tv-apps\//);
        }
        const settings = screen.getByRole("button", { name: "Settings" });
        expect(settings.textContent).toBe("");
        expect(settings.querySelector("svg")).not.toBeNull();
        expect(screen.getByRole("button", { name: "Some channel" }).textContent).toBe(
            "Some channel"
        );
        fireEvent.click(screen.getByRole("button", { name: "Prime Video" }));
        expect(onAct).toHaveBeenCalledWith("launch", { action: "launch", app: "prime_video" });
    });
});

describe("the Polaris key", () => {
    it("wears the Polaris mark and opens Polaris TV where it runs", () => {
        placeTv = { keyId: "key-1", name: "Living room" };
        const onOpen = vi.fn();
        render(withMessages(<PlaceTvOpenKey deviceId="tv-1" onOpen={onOpen} />));
        const key = screen.getByRole("button");
        expect(key.getAttribute("aria-label")).not.toBe("");
        expect(key.textContent).toBe("");
        expect(key.querySelector("img")?.getAttribute("src")).toBe("/icon.svg");
        fireEvent.click(key);
        expect(onOpen).toHaveBeenCalledOnce();
    });

    it("is not drawn on a TV without Polaris TV", () => {
        render(withMessages(<PlaceTvOpenKey deviceId="tv-1" onOpen={vi.fn()} />));
        expect(screen.queryByRole("button")).toBeNull();
    });
});

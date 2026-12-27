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

const tv = (apps: readonly string[], keys: readonly string[] = ["home"], text = false) =>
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
            keys,
            text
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
            for (const src of [logo!.src, logo!.darkSrc ?? logo!.src])
                expect(existsSync(join(__dirname, "../../public", src)), src).toBe(true);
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
            for (const src of [logo!.src, logo!.darkSrc ?? logo!.src])
                expect(existsSync(join(__dirname, "../../public", src)), src).toBe(true);
        }
    });

    it("has none for a name it does not know", () => {
        expect(tvAppLogo("constructor")).toBeNull();
        expect(tvAppLogo("some_channel")).toBeNull();
    });
});

describe("the app keys", () => {
    it("draws each app as its wordmark, named for readers, and launches it", () => {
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
            // A normal key of the theme: no fixed tile behind the wordmark.
            expect(key.className).not.toMatch(/bg-(white|black)/);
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

describe("a wordmark in each theme", () => {
    const sources = (name: string) =>
        [...screen.getByRole("button", { name }).querySelectorAll("img")].map((image) => [
            image.getAttribute("src"),
            image.className
        ]);

    it("swaps in the brand's dark file, or its one-color version", () => {
        render(
            withMessages(
                <TvRemote
                    device={tv(["YouTube", "Apple TV", "Spotify"])}
                    canControl
                    onAct={vi.fn()}
                />
            )
        );
        const [light, dark] = sources("YouTube");
        expect(light![0]).toBe("/logos/tv-apps/youtube.svg");
        expect(light![1]).toContain("dark:hidden");
        expect(dark![0]).toBe("/logos/tv-apps/youtube-dark.svg");
        expect(dark![1]).toContain("dark:block");
        expect(sources("Apple TV")[0]![1]).toContain("dark:invert");
        expect(sources("Spotify")[0]![1]).toContain("brightness-0 dark:brightness-100");
    });
});

describe("Settings", () => {
    it("is one control where the remote has its own key", () => {
        render(
            withMessages(
                <TvRemote
                    device={tv(["Netflix", "Settings"], ["home", "settings"])}
                    canControl
                    onAct={vi.fn()}
                />
            )
        );
        expect(screen.getAllByRole("button", { name: "Settings" })).toHaveLength(1);
    });
});

describe("the computer keyboard on a remote in a panel", () => {
    const keys = ["up", "num_5"];
    const press = (onAct: ReturnType<typeof vi.fn>) => onAct.mock.calls.map((call) => call[1]);

    it("drives the TV with nothing opened, and leaves a field alone", () => {
        const onAct = vi.fn();
        render(
            <>
                <input aria-label="elsewhere" />
                {withMessages(<TvRemote device={tv([], keys)} canControl onAct={onAct} />)}
            </>
        );
        fireEvent.keyDown(screen.getByLabelText("elsewhere"), { key: "ArrowUp" });
        fireEvent.keyDown(screen.getByLabelText("elsewhere"), { key: "5" });
        fireEvent.keyDown(document.body, { key: "5", ctrlKey: true });
        expect(onAct).not.toHaveBeenCalled();
        expect(fireEvent.keyDown(document.body, { key: "ArrowUp", code: "ArrowUp" })).toBe(false);
        fireEvent.keyUp(document.body, { key: "ArrowUp", code: "ArrowUp" });
        fireEvent.keyDown(document.body, { key: "5", code: "Digit5" });
        fireEvent.keyUp(document.body, { key: "5", code: "Digit5" });
        expect(press(onAct)).toEqual([
            { action: "press", key: "up" },
            { action: "press", key: "num_5" }
        ]);
    });

    it("leaves Escape to whatever closes the panel, and keeps Backspace as Back", () => {
        const onAct = vi.fn();
        render(withMessages(<TvRemote device={tv([], ["back"])} canControl onAct={onAct} />));
        expect(fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" })).toBe(true);
        expect(onAct).not.toHaveBeenCalled();
        fireEvent.keyDown(document.body, { key: "Backspace", code: "Backspace" });
        fireEvent.keyUp(document.body, { key: "Backspace", code: "Backspace" });
        expect(press(onAct)).toEqual([{ action: "press", key: "back" }]);
    });

    it("is read by the newest remote only", () => {
        const first = vi.fn();
        const second = vi.fn();
        render(
            withMessages(
                <>
                    <TvRemote device={tv([], keys)} canControl onAct={first} />
                    <TvRemote device={tv([], keys)} canControl onAct={second} />
                </>
            )
        );
        fireEvent.keyDown(document.body, { key: "5" });
        fireEvent.keyUp(document.body, { key: "5" });
        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledOnce();
    });

    it("types with one keyboard control, digits pressed and letters as text", async () => {
        const onAct = vi.fn();
        render(
            withMessages(<TvRemote device={tv([], ["num_1"], true)} canControl onAct={onAct} />)
        );
        expect(screen.queryByRole("button", { name: /123|Numbers/ })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Keyboard" }));
        // The pad for touch screens lives inside it.
        expect(screen.getByRole("button", { name: "1" })).toBeTruthy();
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "a1" } });
        await vi.waitFor(() =>
            expect(press(onAct)).toEqual([
                { action: "press", text: "a" },
                { action: "press", key: "num_1" }
            ])
        );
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

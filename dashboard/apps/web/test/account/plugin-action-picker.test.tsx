// @vitest-environment jsdom

/**
 * The picker an `action` setting is chosen with: the actions in categories,
 * each under the logo of the app it reaches, each with an icon, searched, and
 * picked with the keyboard as well as the pointer.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readPluginManifest } from "@polaris/core/device-plugins";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useLocale: () => "en-US",
    useTranslations: () => (key: string) => key
}));

const { ActionPicker } = await import("@/app/(app)/account/plugins/action-picker");
const { ACTION_CATEGORIES, actionCatalog, actionIcon, deviceActionCategory } = await import("@/app/(app)/account/plugins/action-catalog");
const { BRAND_TILES, contrastRatio, inkOn } = await import("@/app/(app)/account/plugins/action-marks");
type DeviceActionOption = import("@/app/(app)/account/plugins/plugin-actions").DeviceActionOption;

const raw = JSON.parse(readFileSync(join(process.cwd(), "../../../clients/device-plugins/hercules-stream100/manifest.json"), "utf8")) as Record<string, unknown>;
const manifest = readPluginManifest(raw)!;

const extra: DeviceActionOption[] = [
    ...(manifest.actions ?? []).map((action) => ({ value: action.value, label: action.label["en-US"], source: "device" as const, hint: "device" })),
    { value: "custom:abc", label: "Open my notes", source: "custom", hint: "custom" },
    { value: "launcher:system:lock", label: "Lock the screen", source: "launcher", hint: "launcher" },
    { value: "launcher:page:/tasks", label: "Tasks", source: "launcher", hint: "launcher" }
];
const words = { none: "Nothing", call: (action: string) => `call ${action}`, missing: "Not found" };

afterEach(cleanup);

describe("the action catalog", () => {
    it("sorts a plugin's own actions under the app each one reaches, by its value alone", () => {
        expect(deviceActionCategory("device:discord.mute")).toBe("discord");
        expect(deviceActionCategory("device:media.playPause")).toBe("media");
        expect(deviceActionCategory("device:stream.record")).toBe("stream");
        expect(deviceActionCategory("device:muteAll")).toBe("device");
        expect(deviceActionCategory("device:somethingElse.run")).toBe("device");
    });

    it("puts every action in one category, in the drawn order, with the held one kept when nothing offers it", () => {
        const { categories } = actionCatalog(words, extra, "custom:gone");
        expect(categories.map((category) => category.id)).toEqual(["calls", "device", "discord", "media", "stream", "custom", "pages", "system", "missing"]);
        expect(categories.flatMap((category) => category.items)).toHaveLength(5 + extra.length + 1);
        expect(categories.every((category) => ACTION_CATEGORIES.includes(category.id))).toBe(true);
        expect(categories.find((category) => category.id === "system")?.items.map((item) => item.value)).toEqual(["launcher:system:lock"]);
    });

    it("gives the actions of one kind the same icon, and different kinds different ones", () => {
        expect(actionIcon("device:solo1", "device")).toBe(actionIcon("device:solo4", "device"));
        expect(actionIcon("device:media.next", "media")).not.toBe(actionIcon("device:media.previous", "media"));
        expect(actionIcon("device:discord.mute", "discord")).not.toBe(actionIcon("device:stream.muteSource", "stream"));
    });
});

describe("the brand tiles", () => {
    it("draw each logo in ink that reads on its brand color", () => {
        for (const [brand, color] of Object.entries(BRAND_TILES)) expect(contrastRatio(color, inkOn(color)), brand).toBeGreaterThanOrEqual(4.5);
    });
});

describe("the action picker", () => {
    function open(onChange = vi.fn()) {
        render(<ActionPicker value="call.mic" extra={extra} label="Button 1" onChange={onChange} />);
        return onChange;
    }

    it("lists the actions in titled categories, each action with its icon", async () => {
        const user = userEvent.setup();
        open();
        await user.click(screen.getByRole("button", { name: "Button 1" }));
        const discord = await screen.findByRole("group", { name: "plugins.picker.category.discord" });
        expect(within(discord).getByText("plugins.picker.category.discord")).toBeTruthy();
        expect(within(discord).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
            "Discord: mute",
            "Discord: deafen",
            "Discord: mute on",
            "Discord: unmute",
            "Discord: deafen on",
            "Discord: undeafen",
            "Discord: push to talk (hold)",
            "Discord: leave the voice channel"
        ]);
        for (const item of screen.getAllByRole("menuitem")) expect(item.querySelector("svg"), item.textContent ?? "").not.toBeNull();
        expect(screen.getByRole("group", { name: "plugins.picker.category.stream" })).toBeTruthy();
    });

    it("narrows to what is typed, by action or by category, and says when nothing matches", async () => {
        const user = userEvent.setup();
        open();
        await user.click(screen.getByRole("button", { name: "Button 1" }));
        const search = await screen.findByPlaceholderText("plugins.picker.search");
        await user.type(search, "scene");
        await waitFor(() => expect(screen.getAllByRole("menuitem").every((item) => /scene/i.test(item.textContent ?? ""))).toBe(true));
        await user.clear(search);
        await user.type(search, "zzzz");
        expect(await screen.findByText("plugins.picker.empty")).toBeTruthy();
    });

    it("picks with the keyboard from the search box", async () => {
        const user = userEvent.setup();
        const onChange = open();
        await user.click(screen.getByRole("button", { name: "Button 1" }));
        const search = await screen.findByPlaceholderText("plugins.picker.search");
        await waitFor(() => expect(document.activeElement).toBe(search));
        await user.type(search, "lock the{Enter}");
        expect(onChange).toHaveBeenCalledWith("launcher:system:lock");
    });

    it("keeps nothing as nothing", async () => {
        const user = userEvent.setup();
        const onChange = open();
        await user.click(screen.getByRole("button", { name: "Button 1" }));
        await user.click(await screen.findByRole("menuitem", { name: "plugins.action.none" }));
        expect(onChange).toHaveBeenCalledWith(null);
    });
});

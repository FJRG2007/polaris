// @vitest-environment jsdom

import { join, relative, sep } from "node:path";
import { Slider, formatSliderValue } from "@polaris/ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginSettingSchema } from "@polaris/core/device-plugins";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

/**
 * Every slider shows its value.
 *
 * "Screen brightness" with a thumb two thirds along says nothing about where it
 * is, and a slider kept being drawn as a bare range input one screen at a time.
 * So every screen draws `Slider` (or the big `ControlSlider`) from
 * `@polaris/ui`, both of which require a `format` and draw the value beside or
 * inside the track. A raw `type="range"` or a hand-made `role="slider"` is
 * checked for here across every app and package rather than reviewed. A file
 * that genuinely needs one goes in the allowlist with the reason.
 */
const DASHBOARD = join(__dirname, "..", "..", "..", "..");

/** Files allowed a raw range input or slider role, by path from `dashboard/`, and why. */
const ALLOWED: Record<string, string> = {
    "packages/ui/src/components/slider.tsx": "The shared slider itself.",
    "apps/web/src/app/(app)/automations/[id]/history-controls.tsx":
        "No slider: the range type only appears in the selector that keeps undo and redo keys away from form fields.",
    "packages/ui/src/components/control-slider.tsx": "The shared big slider itself.",
    "apps/extension/src/entrypoints/popup/generator.tsx":
        "The popup ships without the design system; the length is typed and shown in the number box beside the slider.",
    "apps/web/src/app/(app)/analytics/replay-player.tsx":
        "A seek bar with the recording's event markers on it; the elapsed and total time are drawn beside it.",
    "apps/places/src/screens/devices/color-wheel.tsx": "A two-dimensional wheel: the value is the color itself.",
    "apps/places/src/screens/devices/controls/thermostat-dial.tsx":
        "A circular dial with the target drawn large in its middle.",
    "packages/diagrams/src/editor/components/Range.tsx":
        "The diagram editor's own opacity control, with its value in a bubble over the thumb.",
    "packages/genoffice-docs/src/renderer/App.tsx": "Ported editor; the zoom value is drawn beside the slider.",
    "packages/genoffice-docs/src/renderer/components/PictureDialogs.tsx":
        "Ported editor; the tolerance is drawn beside the slider.",
    "packages/genoffice-markdown/src/renderer/App.tsx": "Ported editor; the zoom value is drawn beside the slider.",
    "packages/genoffice-pdf/src/renderer/App.tsx": "Ported editor; the zoom value is drawn beside the slider.",
    "packages/genoffice-pdf/src/renderer/ImageDialogs.tsx": "Ported editor; the tolerance is drawn beside the slider.",
    "packages/genoffice-pdf/src/renderer/StampDialog.tsx": "Ported editor; each value is drawn beside its slider.",
    "packages/genoffice-slides/src/renderer/App.tsx": "Ported editor; the zoom value is drawn beside the slider.",
    "packages/genoffice-slides/src/renderer/components/CutoutDialog.tsx":
        "Ported editor; the tolerance is drawn beside the slider.",
    "packages/genoffice-slides/src/renderer/components/FormatPane.tsx":
        "Ported editor; the value is typed and shown in the box beside the slider."
};

const RAW = /type=(?:"range"|\{\s*"range"\s*\}|'range')|role=(?:"slider"|\{\s*"slider"\s*\})/;

/** Every non-test source file under a directory. */
function sources(dir: string): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(dir)) {
        if (entry === "node_modules" || entry === ".next" || entry === "dist") continue;
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
            found.push(...sources(path));
            continue;
        }
        if (/\.(?:tsx?|jsx?)$/.test(entry) && !/\.test\.[jt]sx?$/.test(entry)) found.push(path);
    }
    return found;
}

/** Every `src` directory under `apps/*` and `packages/*`. */
function roots(): string[] {
    return ["apps", "packages"].flatMap((group) =>
        readdirSync(join(DASHBOARD, group))
            .map((name) => join(DASHBOARD, group, name, "src"))
            .filter((path) => existsSync(path))
    );
}

/** The source without its comments: a comment that names a range input draws none. */
function code(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("no slider without its value", () => {
    const files = roots().flatMap(sources);
    const key = (path: string) => relative(DASHBOARD, path).split(sep).join("/");

    it("scans the apps and packages", () => {
        expect(files.length).toBeGreaterThan(100);
        expect(files.some((path) => key(path) === "apps/web/src/app/(app)/account/plugins/plugins-view.tsx")).toBe(true);
    });

    it("finds no raw range input or slider role outside the allowlist", () => {
        const offenders = files
            .filter((path) => RAW.test(code(readFileSync(path, "utf8"))))
            .map(key)
            .filter((path) => !(path in ALLOWED));
        expect(offenders).toEqual([]);
    });

    it("gives every allowlisted file a reason and keeps no stale entry", () => {
        for (const [path, reason] of Object.entries(ALLOWED)) {
            expect(reason.trim()).not.toBe("");
            expect(existsSync(join(DASHBOARD, path)), `${path} no longer exists`).toBe(true);
            expect(RAW.test(code(readFileSync(join(DASHBOARD, path), "utf8"))), `${path} no longer has one`).toBe(true);
        }
    });

    it("catches one written in JSX", () => {
        expect(RAW.test(code('<input\n    type="range"\n    min={0}'))).toBe(true);
        expect(RAW.test(code('<div role="slider" tabIndex={0}'))).toBe(true);
        expect(RAW.test(code('/** the old type="range" input */'))).toBe(false);
    });
});

describe("Slider", () => {
    afterEach(cleanup);

    it("shows its value beside the track and follows every change", () => {
        const onValueChange = vi.fn();
        const { container, rerender } = render(
            <Slider aria-label="Volume" value={70} min={0} max={100} format={(v) => `${v}%`} onValueChange={onValueChange} />
        );
        const input = screen.getByRole("slider", { name: "Volume" });
        const label = container.querySelector("[data-slider-value]");
        expect(label?.textContent).toBe("70%");
        expect(input.getAttribute("aria-valuetext")).toBe("70%");
        fireEvent.change(input, { target: { value: "35" } });
        expect(onValueChange).toHaveBeenCalledWith(35);
        rerender(<Slider aria-label="Volume" value={35} min={0} max={100} format={(v) => `${v}%`} onValueChange={onValueChange} />);
        expect(label?.textContent).toBe("35%");
    });

    it("keeps the value as wide as the widest one, so the track does not move", () => {
        const { container } = render(
            <Slider aria-label="Delay" value={5} min={0} max={1000} format={(v) => `${v} ms`} onValueChange={() => {}} />
        );
        expect((container.querySelector("[data-slider-value]") as HTMLElement).style.minWidth).toBe("7ch");
    });

    it("lets a screen reader hear other words than the label shows", () => {
        render(
            <Slider aria-label="Size" value={2} min={0} max={4} format={(v) => `${v}px`} valueText={(v) => `${v} pixels`} onValueChange={() => {}} />
        );
        expect(screen.getByRole("slider").getAttribute("aria-valuetext")).toBe("2 pixels");
    });
});

describe("slider units", () => {
    it("reads each unit in the reader's language", () => {
        expect(formatSliderValue(70, "percent", "en-US")).toBe("70%");
        expect(formatSliderValue(250, "milliseconds", "en-US")).toBe("250 ms");
        expect(formatSliderValue(-12, "decibels", "en-US")).toBe("-12 dB");
        expect(formatSliderValue(1.5, "times", "en-US")).toBe("1.5x");
        expect(formatSliderValue(1.5, "times", "es-ES")).toBe("1,5x");
        expect(formatSliderValue(90, "degrees", "en-US")).toBe("90°");
        expect(formatSliderValue(5, "seconds", "es-ES")).toBe("5 s");
        expect(formatSliderValue(12, undefined, "en-US")).toBe("12");
    });

    it("takes a unit on a plugin's range setting, and ignores one it does not know", () => {
        const range = { kind: "range", key: "brightness", label: { "en-US": "Brightness" }, min: 10, max: 100, step: 5, default: 80 };
        expect(pluginSettingSchema.parse({ ...range, unit: "percent" })).toMatchObject({ unit: "percent" });
        expect((pluginSettingSchema.parse(range) as { unit?: string }).unit).toBeUndefined();
        const unknown = pluginSettingSchema.parse({ ...range, unit: "lumens" }) as { key: string; unit?: string };
        expect(unknown.key).toBe("brightness");
        expect(unknown.unit).toBeUndefined();
    });
});

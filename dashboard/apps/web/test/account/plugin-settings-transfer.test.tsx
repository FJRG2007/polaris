// @vitest-environment jsdom
/**
 * Export and Import on a plugin's settings page: a file is read back as a
 * preview of what changes, nothing changes until Import is pressed, and Undo
 * puts back exactly what was there. Stream Control's own file is read by the
 * desktop app, and its settings on this computer get a shortcut of their own.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readPluginManifest, readPluginSettingValues } from "@polaris/core/device-plugins";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useLocale: () => "en-US",
    useTranslations: () => (key: string, values?: Record<string, string | number>) => (values ? `${key}:${Object.values(values).join(",")}` : key)
}));
vi.mock("@/components/desktop-app", () => ({ useDesktopBridge: () => null }));
const toasts = vi.hoisted(() => ({ shown: [] as { title: string; actions?: { run?: () => Promise<string | null> }[] }[] }));
vi.mock("@polaris/ui", async (importOriginal) => ({ ...(await importOriginal<object>()), useToast: () => ({ show: (toast: { title: string }) => toasts.shown.push(toast) }) }));

const { PluginSettingsTransfer } = await import("@/app/(app)/account/plugins/plugin-settings-transfer");
const { settingsFile } = await import("@/lib/device-plugin-settings-file");

const manifest = readPluginManifest(JSON.parse(readFileSync(join(process.cwd(), "../../../clients/device-plugins/hercules-stream100/manifest.json"), "utf8")))!;
const values = { ...readPluginSettingValues(manifest.settings, {}), streamSecret: "kept-here" };

/** What the desktop app reads from a Stream Control file: a synthetic two-page setup, not anybody's own. */
const IMPORTED = {
    pages: 3,
    controls: [
        { page: 0, slot: 2, control: "knob" as const, official: "Apps > Multi-app volume", name: "Media", mapped: { key: "knob2", value: "apps" }, kept: true },
        { page: 0, slot: 1, control: "button" as const, official: "Discord > Mute", name: "Mute", mapped: { key: "button1", value: "device:discord.mute" }, kept: true },
        { page: 0, slot: 3, control: "button" as const, official: "Sounds > Soundboard", name: "Boom", mapped: null, kept: false },
        { page: 1, slot: 1, control: "button" as const, official: "Actions > Previous page", name: "Back", mapped: { key: "page2Button1", value: "device:page.previous" }, kept: true },
        { page: 2, slot: 1, control: "knob" as const, official: "Apps > Multi-app volume", name: "Music", mapped: null, kept: true }
    ],
    values: { knob2: "apps", knob2Name: "Media", programs: "2: Example Browser", button1: "device:discord.mute", button4: "device:page.next", page2Button1: "device:page.previous" }
};

function bridgeWith(found: boolean) {
    return {
        official: vi.fn(async (_id: string, request: { kind: string; text?: string }) => {
            if (request.kind === "look") return { found: null, imported: found ? IMPORTED : null, backup: null, driverInUse: false };
            if (request.kind === "parse") return { imported: request.text?.includes("Device_SN_") ? IMPORTED : null };
            return null;
        })
    };
}

function pick(file: File) {
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);
}

afterEach(() => {
    cleanup();
    toasts.shown.length = 0;
    vi.unstubAllGlobals();
});

describe("importing settings", () => {
    it("previews a Stream Control file, applies only on Import, says what is left behind, and undoes it", async () => {
        const bridge = bridgeWith(false);
        const onChange = vi.fn();
        render(<PluginSettingsTransfer bridge={bridge as never} manifest={manifest} values={values} onChange={onChange} />);
        const ini = ["[General]", "Token=fixture-token", "[Device_SN_0000000000000000]", "pages\\page_0\\pageContent\\1\\knobDescriptor=@Variant()"].join("\n");
        pick(new File([ini], "Stream Control.ini"));
        await screen.findByText("plugins.transfer.previewIntro");
        expect(bridge.official).toHaveBeenCalledWith("hercules-stream100", { kind: "parse", text: ini });
        expect(onChange).not.toHaveBeenCalled();
        // The Discord buttons need their keybind, and what does not come over is named.
        expect(screen.getByText("plugins.transfer.discordHint")).toBeTruthy();
        expect(screen.getByText("plugins.transfer.pagesKept:3")).toBeTruthy();
        expect(screen.getByText(/plugins\.transfer\.droppedControl:1,.*Boom/)).toBeTruthy();
        expect(screen.getByText(/plugins\.transfer\.droppedControl:3,.*Music/)).toBeTruthy();
        fireEvent.click(screen.getByText("plugins.transfer.apply"));
        expect(onChange).toHaveBeenCalledTimes(1);
        const applied = onChange.mock.calls[0]![0] as Record<string, unknown>;
        expect(applied).toMatchObject({ knob2: "apps", programs: "2: Example Browser", button1: "device:discord.mute", page2Button1: "device:page.previous" });
        expect("streamSecret" in applied).toBe(false);
        fireEvent.click(screen.getByText("plugins.transfer.undo"));
        expect(onChange).toHaveBeenLastCalledWith({
            knob2: values.knob2,
            knob2Name: values.knob2Name,
            programs: values.programs,
            button1: values.button1,
            button4: values.button4,
            page2Button1: values.page2Button1
        });
        expect(screen.queryByText("plugins.transfer.undo")).toBeNull();
    });

    it("reads its own export back, and refuses a file that is not settings, with no preview", async () => {
        const onChange = vi.fn();
        render(<PluginSettingsTransfer bridge={bridgeWith(false) as never} manifest={manifest} values={values} onChange={onChange} />);
        const { text } = settingsFile(manifest, { ...values, knob1: "music" });
        pick(new File([text], "hercules-stream100-settings.json"));
        await screen.findByText("plugins.transfer.previewIntro");
        fireEvent.click(screen.getByText("plugins.transfer.apply"));
        expect(onChange).toHaveBeenCalledWith({ knob1: "music" });
        pick(new File(["hello"], "notes.txt"));
        await waitFor(() => expect(toasts.shown.map((toast) => toast.title)).toContain("plugins.transfer.error.notSettings"));
    });

    it("offers Stream Control's settings on this computer, and an app too old to read a file says to update", async () => {
        const bridge = bridgeWith(true);
        const onChange = vi.fn();
        render(<PluginSettingsTransfer bridge={bridge as never} manifest={manifest} values={values} onChange={onChange} />);
        fireEvent.click(await screen.findByText("plugins.transfer.fromOfficial"));
        await screen.findByText("plugins.transfer.previewOfficialTitle");
        fireEvent.click(screen.getByText("plugins.transfer.cancel"));
        expect(onChange).not.toHaveBeenCalled();
        cleanup();
        render(<PluginSettingsTransfer bridge={{ official: vi.fn(async () => null) } as never} manifest={manifest} values={values} onChange={onChange} />);
        expect(screen.queryByText("plugins.transfer.fromOfficial")).toBeNull();
        pick(new File(["[Device_SN_1]\npages\\page_0\\pageContent\\1\\knobDescriptor=x\n"], "Stream Control.ini"));
        await waitFor(() => expect(toasts.shown.map((toast) => toast.title)).toContain("plugins.transfer.error.updateDesktop"));
    });
});

describe("exporting settings", () => {
    it("downloads a file without the password", async () => {
        const blobs: Blob[] = [];
        vi.stubGlobal("URL", { ...URL, createObjectURL: (blob: Blob) => (blobs.push(blob), "blob:settings"), revokeObjectURL: () => undefined });
        render(<PluginSettingsTransfer bridge={bridgeWith(false) as never} manifest={manifest} values={values} onChange={vi.fn()} />);
        fireEvent.click(screen.getByText("plugins.transfer.export"));
        const text = await blobs[0]!.text();
        expect(JSON.parse(text)).toMatchObject({ format: "polaris-device-profile", plugin: "hercules-stream100" });
        expect(text).not.toContain("kept-here");
        expect(toasts.shown.map((toast) => toast.title)).toContain("plugins.transfer.exported");
    });
});

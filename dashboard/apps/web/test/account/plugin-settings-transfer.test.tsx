// @vitest-environment jsdom
/**
 * Export and Import on a plugin's settings page: a file is read back as a
 * preview of what changes, nothing changes until Import is pressed, and Undo
 * puts back exactly what was there. The plugin's import source (its manifest's
 * `importSource`) is named from the manifest, its file is read by the desktop
 * app, and its settings on this computer get a shortcut of their own.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
    readPluginManifest,
    readPluginSettingValues,
    type PluginPageRequest
} from "@polaris/core/device-plugins";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useLocale: () => "en-US",
    useTranslations: () => (key: string, values?: Record<string, string | number>) =>
        values ? `${key}:${Object.values(values).join(",")}` : key
}));
vi.mock("@/components/desktop-app", () => ({ useDesktopBridge: () => null }));
// The shared picker, answering with whatever the test picked.
const picked = vi.hoisted(() => ({ files: [] as File[], accept: [] as (string | undefined)[] }));
vi.mock("@/components/file-picker/use-choose-files", () => ({
    useChooseFiles: () => [
        async (options?: { accept?: string }) => {
            picked.accept.push(options?.accept);
            return picked.files.splice(0);
        },
        null
    ]
}));
const toasts = vi.hoisted(() => ({
    shown: [] as { title: string; actions?: { run?: () => Promise<string | null> }[] }[]
}));
vi.mock("@polaris/ui", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useToast: () => ({ show: (toast: { title: string }) => toasts.shown.push(toast) })
}));

const { PluginSettingsTransfer, pageCarry, usesDiscord } =
    await import("@/app/(app)/account/plugins/plugin-settings-transfer");
const { settingsFile } = await import("@/lib/device-plugin-settings-file");

const manifest = readPluginManifest(
    JSON.parse(
        readFileSync(
            join(process.cwd(), "../../../clients/device-plugins/hercules-stream100/manifest.json"),
            "utf8"
        )
    )
)!;
const values = { ...readPluginSettingValues(manifest.settings, {}), streamSecret: "kept-here" };

/** What the desktop app reads from a Stream Control file: a synthetic two-page setup, not anybody's own. */
const IMPORTED = {
    pages: 3,
    keptPages: 2,
    controls: [
        {
            page: 0,
            slot: 2,
            control: "knob" as const,
            official: "Apps > Multi-app volume",
            name: "Media",
            mapped: { key: "knob2", value: "apps" },
            kept: true
        },
        {
            page: 0,
            slot: 1,
            control: "button" as const,
            official: "Discord > Mute",
            name: "Mute",
            mapped: { key: "button1", value: "device:discord.mute" },
            kept: true
        },
        {
            page: 0,
            slot: 3,
            control: "button" as const,
            official: "Sounds > Soundboard",
            name: "Boom",
            mapped: null,
            kept: false
        },
        {
            page: 1,
            slot: 1,
            control: "button" as const,
            official: "Actions > Previous page",
            name: "Back",
            mapped: { key: "page2Button1", value: "device:page.previous" },
            kept: true
        },
        {
            page: 2,
            slot: 1,
            control: "knob" as const,
            official: "Apps > Multi-app volume",
            name: "Music",
            mapped: null,
            kept: true
        }
    ],
    values: {
        knob2: "apps",
        knob2Name: "Media",
        programs: "2: Example Browser",
        button1: "device:discord.mute",
        button4: "device:page.next",
        page2Button1: "device:page.previous"
    }
};

function bridgeWith(found: boolean) {
    return {
        official: vi.fn(async (_id: string, request: { kind: string; text?: string }) => {
            if (request.kind === "look")
                return {
                    found: null,
                    imported: found ? IMPORTED : null,
                    backup: null,
                    driverInUse: false
                };
            if (request.kind === "parse")
                return { imported: request.text?.includes("Device_SN_") ? IMPORTED : null };
            return null;
        })
    };
}

function pick(file: File) {
    picked.files = [file];
    fireEvent.click(screen.getByText("plugins.transfer.import"));
}

const SOURCE = "Hercules Stream Control";
const onPages = vi.fn(async (_request: PluginPageRequest): Promise<string | null> => null);

afterEach(() => {
    cleanup();
    toasts.shown.length = 0;
    picked.files = [];
    picked.accept.length = 0;
    vi.unstubAllGlobals();
    onPages.mockReset();
    onPages.mockImplementation(async () => null);
});

describe("importing settings", () => {
    it("previews a Stream Control file, applies only on Import, says what is left behind, and undoes it", async () => {
        const bridge = bridgeWith(false);
        const onChange = vi.fn();
        render(
            <PluginSettingsTransfer
                bridge={bridge as never}
                manifest={manifest}
                values={values}
                onChange={onChange}
                onPages={onPages}
            />
        );
        const ini = [
            "[General]",
            "Token=fixture-token",
            "[Device_SN_0000000000000000]",
            "pages\\page_0\\pageContent\\1\\knobDescriptor=@Variant()"
        ].join("\n");
        pick(new File([ini], "Stream Control.ini"));
        await screen.findByText("plugins.transfer.previewIntro");
        expect(bridge.official).toHaveBeenCalledWith("hercules-stream100", {
            kind: "parse",
            text: ini
        });
        // The picker takes the import source's files beside Polaris' own.
        expect(picked.accept).toEqual([".json,application/json,.ini"]);
        expect(onChange).not.toHaveBeenCalled();
        // The Discord buttons need their keybind, and what does not come over is named.
        expect(screen.getByText("plugins.transfer.discordHint")).toBeTruthy();
        expect(screen.getByText("plugins.transfer.pagesKept:2,3")).toBeTruthy();
        expect(screen.getByText(/plugins\.transfer\.droppedControl:1,.*Boom/)).toBeTruthy();
        expect(screen.getByText(/plugins\.transfer\.droppedControl:3,.*Music/)).toBeTruthy();
        // The file's second page is added before its values, so they have a page to land on.
        expect(screen.getByText("plugins.transfer.pagesAdded:1")).toBeTruthy();
        fireEvent.click(screen.getByText("plugins.transfer.apply"));
        await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
        expect(onPages.mock.calls.map(([request]) => request)).toEqual([{ op: "page-add" }]);
        const applied = onChange.mock.calls[0]![0] as Record<string, unknown>;
        expect(applied).toMatchObject({
            knob2: "apps",
            programs: "2: Example Browser",
            button1: "device:discord.mute",
            "button1@2": "device:page.previous"
        });
        expect("streamSecret" in applied).toBe(false);
        fireEvent.click(screen.getByText("plugins.transfer.undo"));
        // Undo puts back the values on the page that was there, and removes the page the import added.
        await waitFor(() =>
            expect(onPages).toHaveBeenLastCalledWith({ op: "page-delete", page: 2 })
        );
        expect(onChange).toHaveBeenLastCalledWith({
            knob2: values.knob2,
            knob2Name: values.knob2Name,
            programs: values.programs,
            button1: values.button1,
            button4: values.button4
        });
        expect(screen.queryByText("plugins.transfer.undo")).toBeNull();
    });

    it("reads its own export back, and refuses a file that is not settings, with no preview", async () => {
        const onChange = vi.fn();
        render(
            <PluginSettingsTransfer
                bridge={bridgeWith(false) as never}
                manifest={manifest}
                values={values}
                onChange={onChange}
                onPages={onPages}
            />
        );
        const { text } = settingsFile(manifest, { ...values, knob1: "music" });
        pick(new File([text], "hercules-stream100-settings.json"));
        await screen.findByText("plugins.transfer.previewIntro");
        fireEvent.click(screen.getByText("plugins.transfer.apply"));
        await waitFor(() => expect(onChange).toHaveBeenCalledWith({ knob1: "music" }));
        expect(onPages).not.toHaveBeenCalled();
        pick(new File(["hello"], "notes.txt"));
        await waitFor(() =>
            expect(toasts.shown.map((toast) => toast.title)).toContain(
                "plugins.transfer.error.notSettings"
            )
        );
    });

    it("offers Stream Control's settings on this computer, and an app too old to read a file says to update", async () => {
        const bridge = bridgeWith(true);
        const onChange = vi.fn();
        render(
            <PluginSettingsTransfer
                bridge={bridge as never}
                manifest={manifest}
                values={values}
                onChange={onChange}
                onPages={onPages}
            />
        );
        // One Import button: once the source is found on this computer it opens a menu of both.
        const user = userEvent.setup();
        await waitFor(() =>
            expect(
                screen
                    .getByRole("button", { name: /plugins\.transfer\.import/ })
                    .getAttribute("aria-haspopup")
            ).toBe("menu")
        );
        await user.click(screen.getByRole("button", { name: /plugins\.transfer\.import/ }));
        expect(await screen.findByText("plugins.transfer.fromFile")).toBeTruthy();
        await user.click(screen.getByText(`plugins.transfer.fromSource:${SOURCE}`));
        await screen.findByText(`plugins.transfer.previewSourceTitle:${SOURCE}`);
        fireEvent.click(screen.getByText("plugins.transfer.cancel"));
        expect(onChange).not.toHaveBeenCalled();
        cleanup();
        render(
            <PluginSettingsTransfer
                bridge={{ official: vi.fn(async () => null) } as never}
                manifest={manifest}
                values={values}
                onChange={onChange}
                onPages={onPages}
            />
        );
        expect(screen.queryByText(`plugins.transfer.fromSource:${SOURCE}`)).toBeNull();
        // Not found on this computer: where the source keeps its file is said instead.
        expect(
            screen.getByText(/^plugins\.transfer\.sourcePath:Hercules Stream Control,%APPDATA%/)
        ).toBeTruthy();
        pick(
            new File(
                ["[Device_SN_1]\npages\\page_0\\pageContent\\1\\knobDescriptor=x\n"],
                "Stream Control.ini"
            )
        );
        await waitFor(() =>
            expect(toasts.shown.map((toast) => toast.title)).toContain(
                "plugins.transfer.error.updateDesktop"
            )
        );
    });
});

describe("pages a file brings", () => {
    it("adds the pages past the ones in use with their names, renames the ones it names differently, and never removes one", () => {
        const current = { ...values, "@pages": 2, "@name@1": "Main" };
        expect(pageCarry(current, null)).toEqual({ add: [], renames: [] });
        expect(
            pageCarry(current, { count: 4, names: { 1: "Main", 2: "Games", 4: "Music" } })
        ).toEqual({
            add: [null, "Music"],
            renames: [{ page: 2, name: "Games", before: null }]
        });
        // A file with fewer pages leaves the extra ones in use as they are.
        expect(pageCarry(current, { count: 1, names: { 1: "Work" } })).toEqual({
            add: [],
            renames: [{ page: 1, name: "Work", before: "Main" }]
        });
        // Never past the ceiling.
        expect(pageCarry(current, { count: 50, names: {} }).add).toHaveLength(8);
    });

    it("renames a page from the file, and when adding a page fails, takes back the ones it added and changes no value", async () => {
        const onChange = vi.fn();
        render(
            <PluginSettingsTransfer
                bridge={bridgeWith(false) as never}
                manifest={manifest}
                values={values}
                onChange={onChange}
                onPages={onPages}
            />
        );
        const named = settingsFile(manifest, {
            ...values,
            "@pages": 3,
            "@name@1": "Desk",
            "@name@3": "Stream",
            "button1@3": "device:page.previous"
        }).text;
        pick(new File([named], "hercules-stream100-settings.json"));
        await screen.findByText("plugins.transfer.previewIntro");
        expect(screen.getByText("plugins.transfer.pagesAdded:2")).toBeTruthy();
        expect(screen.getByText("plugins.transfer.pagesRenamed:1")).toBeTruthy();
        onPages.mockImplementation(async (request) =>
            request.op === "page-add" && onPages.mock.calls.length > 1
                ? "No room for another page"
                : null
        );
        fireEvent.click(screen.getByText("plugins.transfer.apply"));
        await waitFor(() =>
            expect(toasts.shown.map((toast) => toast.title)).toContain("No room for another page")
        );
        expect(onPages.mock.calls.map(([request]) => request)).toEqual([
            { op: "page-add" },
            { op: "page-add", name: "Stream" },
            { op: "page-delete", page: 2 }
        ]);
        expect(onChange).not.toHaveBeenCalled();
        // The preview stays, so Import can be tried again.
        expect(screen.getByText("plugins.transfer.apply")).toBeTruthy();
        onPages.mockReset();
        onPages.mockImplementation(async () => null);
        fireEvent.click(screen.getByText("plugins.transfer.apply"));
        await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
        expect(onPages.mock.calls.map(([request]) => request)).toEqual([
            { op: "page-add" },
            { op: "page-add", name: "Stream" },
            { op: "page-rename", page: 1, name: "Desk" }
        ]);
        expect(onChange.mock.calls[0]![0]).toMatchObject({ "button1@3": "device:page.previous" });
    });
});

describe("a plugin with no import source", () => {
    it("names no other app, never asks the desktop app, and takes only Polaris' own files", async () => {
        const bridge = bridgeWith(true);
        const plain = { ...manifest, importSource: undefined };
        render(
            <PluginSettingsTransfer
                bridge={bridge as never}
                manifest={plain}
                values={values}
                onChange={vi.fn()}
                onPages={onPages}
            />
        );
        pick(new File(["[Device_SN_1]\n"], "settings.ini"));
        await waitFor(() =>
            expect(toasts.shown.map((toast) => toast.title)).toContain(
                "plugins.transfer.error.notSettings"
            )
        );
        expect(picked.accept).toEqual([".json,application/json"]);
        expect(bridge.official).not.toHaveBeenCalled();
        expect(screen.queryByText(/plugins\.transfer\.(fromSource|sourcePath)/)).toBeNull();
    });
});

describe("exporting settings", () => {
    it("downloads a file without the password", async () => {
        const blobs: Blob[] = [];
        vi.stubGlobal("URL", {
            ...URL,
            createObjectURL: (blob: Blob) => (blobs.push(blob), "blob:settings"),
            revokeObjectURL: () => undefined
        });
        render(
            <PluginSettingsTransfer
                bridge={bridgeWith(false) as never}
                manifest={manifest}
                values={values}
                onChange={vi.fn()}
                onPages={onPages}
            />
        );
        fireEvent.click(screen.getByText("plugins.transfer.export"));
        const text = await blobs[0]!.text();
        expect(JSON.parse(text)).toMatchObject({
            format: "polaris-device-profile",
            plugin: "hercules-stream100"
        });
        expect(text).not.toContain("kept-here");
        expect(toasts.shown.map((toast) => toast.title)).toContain("plugins.transfer.exported");
    });
});

describe("the Discord keybind hint", () => {
    it("shows for a Discord action alone or anywhere in a control's list, and not for none", () => {
        expect(usesDiscord({ button1: "device:discord.mute" })).toBe(true);
        expect(
            usesDiscord({
                button1: [{ action: "call.mic" }, { action: "device:discord.mute", delay: 200 }]
            })
        ).toBe(true);
        expect(
            usesDiscord({ button1: [{ action: "call.mic" }], press2: "call.camera", hold3: null })
        ).toBe(false);
    });
});

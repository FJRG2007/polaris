"use client";

/**
 * Export and Import on a plugin's settings: the settings in use to a file,
 * and a file (Polaris' own, or the other app's the plugin names as its
 * `importSource`) read back as a preview of what changes, applied only on
 * confirm and undone in one click. The other app's file is read by the
 * desktop app, never here: this page only names it.
 * The way Stream Deck and Loupedeck move a setup: a file, never an account.
 */

import { actionOptions } from "./device-replica";
import { useEffect, useState } from "react";
import { ChevronDown, Download, FileUp, Undo2, Upload } from "lucide-react";
import { useDeviceActionOptions } from "./plugin-actions";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { lookOfficial, parseOfficialFile, type OfficialControl, type OfficialLook, type PluginsBridge } from "@/lib/device-plugins-client";
import { pluginText, type PluginManifest, type PluginSetting, type PluginSettingValue } from "@polaris/core/device-plugins";
import { Button, cn, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, settingType, useToast } from "@polaris/ui";
import { changesPatch, MAX_SETTINGS_FILE_BYTES, readSettingsFile, settingsChanges, settingsFile, type SettingChange } from "@/lib/device-plugin-settings-file";

type Words = ReturnType<typeof useTranslations<"account">>;
type Values = Readonly<Record<string, PluginSettingValue>>;

function say(t: Words, key: string, values?: Record<string, string | number>): string {
    return (t as unknown as (key: string, values?: Record<string, string | number>) => string)(`plugins.transfer.${key}`, values);
}

function sayPlugins(t: Words, key: string, values?: Record<string, string | number>): string {
    return (t as unknown as (key: string, values?: Record<string, string | number>) => string)(`plugins.${key}`, values);
}

interface Preview {
    readonly source: "file" | "official";
    readonly changes: readonly SettingChange[];
    readonly unfit: number;
    /** The other app's controls that do not carry over, how many pages it had, and how many the plugin keeps. */
    readonly dropped: readonly DroppedControl[];
    readonly pages: number;
    readonly keptPages: number | null;
}

/** Whether any button or knob press runs a Discord toggle, which needs its keybind set in Discord. */
export function usesDiscord(values: Values): boolean {
    return Object.values(values).some((value) => typeof value === "string" && value.startsWith("device:discord."));
}

/** A control Polaris leaves behind, with its page counted from 1 as the other app shows it. */
export interface DroppedControl {
    readonly control: OfficialControl;
    readonly page: number;
}

/** The other app's controls Polaris leaves behind: the desktop app mapped them to nothing (no equivalent, or a page past the ones kept). */
export function droppedControls(controls: readonly OfficialControl[]): DroppedControl[] {
    const pages = [...new Set(controls.map((control) => control.page))].sort((a, b) => a - b);
    return controls.filter((control) => !control.mapped).map((control) => ({ control, page: pages.indexOf(control.page) + 1 }));
}

export function PluginSettingsTransfer({ bridge, manifest, values, onChange }: { bridge: PluginsBridge; manifest: PluginManifest; values: Values; onChange: (patch: Record<string, PluginSettingValue>) => void }) {
    const t = useTranslations("account");
    const locale = useLocale();
    const toast = useToast();
    const actions = useDeviceActionOptions();
    const [chooseFiles, chooser] = useChooseFiles();
    const importSource = manifest.importSource ?? null;
    const source = importSource ? pluginText(importSource.label, locale) : "";
    const [preview, setPreview] = useState<Preview | null>(null);
    const [undo, setUndo] = useState<Record<string, PluginSettingValue> | null>(null);
    const [busy, setBusy] = useState(false);
    // Whether this computer has the import source's settings to bring in; looked at once per plugin.
    const [official, setOfficial] = useState(false);
    const hasSource = importSource !== null;
    useEffect(() => {
        if (!hasSource) return;
        let live = true;
        void lookOfficial(bridge, manifest.id).then((look) => live && setOfficial(Boolean(look?.imported?.values && Object.keys(look.imported.values).length > 0)));
        return () => {
            live = false;
        };
    }, [bridge, manifest.id, hasSource]);

    const describe = (setting: PluginSetting, value: PluginSettingValue): string => {
        switch (setting.kind) {
            case "toggle":
                return say(t, value ? "on" : "off");
            case "choice":
                return pluginText(setting.options.find((option) => option.value === value)?.label ?? { "en-US": String(value) }, locale);
            case "action": {
                const options = actionOptions(t, actions, value);
                const picked = typeof value === "string" ? (value === "call.leave" ? "call.hangup" : value) : null;
                return picked === null ? say(t, "nothing") : (options.find((option) => option.value === picked)?.label ?? picked);
            }
            case "image":
                return say(t, value ? "image" : "noImage");
            case "color":
            case "text":
                return value ? String(value) : say(t, "empty");
            case "range":
                return String(value);
        }
    };
    const groupLabel = (setting: PluginSetting) => {
        const group = manifest.groups.find((item) => item.key === setting.group);
        return group ? pluginText(group.label, locale) : null;
    };

    const show = (from: Preview["source"], incoming: Readonly<Record<string, unknown>>, imported?: NonNullable<OfficialLook["imported"]>) => {
        const { changes, unfit } = settingsChanges(manifest.settings, values, incoming);
        setPreview({ source: from, changes, unfit, dropped: droppedControls(imported?.controls ?? []), pages: imported?.pages ?? 0, keptPages: imported?.keptPages ?? null });
    };

    const exportFile = () => {
        const { text, dropped } = settingsFile(manifest, values);
        const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = `${manifest.id}-settings.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
        toast.show({ title: dropped.length > 0 ? say(t, "droppedImages", { count: dropped.length }) : say(t, "exported") });
    };

    const importFile = async (file: File) => {
        if (file.size > MAX_SETTINGS_FILE_BYTES) {
            toast.show({ title: say(t, "error.tooBig") });
            return;
        }
        setBusy(true);
        try {
            const read = readSettingsFile(await file.text(), manifest.id, hasSource);
            if (read.kind === "error") {
                toast.show({ title: say(t, `error.${read.error}`) });
                return;
            }
            if (read.kind === "polaris") {
                show("file", read.values);
                return;
            }
            const imported = await parseOfficialFile(bridge, manifest.id, read.text);
            if (imported === undefined) toast.show({ title: say(t, "error.updateDesktop") });
            else if (imported === null || !imported.values) toast.show({ title: say(t, imported ? "error.updateDesktop" : "error.notSettings") });
            else show("file", imported.values, imported);
        } catch {
            toast.show({ title: say(t, "error.failed") });
        } finally {
            setBusy(false);
        }
    };

    const importOfficial = async () => {
        setBusy(true);
        const look = await lookOfficial(bridge, manifest.id).catch(() => null);
        setBusy(false);
        const imported = look?.imported;
        if (!imported?.values) {
            toast.show({ title: say(t, "error.sourceGone", { source }) });
            return;
        }
        show("official", imported.values, imported);
    };

    const apply = () => {
        if (!preview || preview.changes.length === 0) return;
        const before = changesPatch(preview.changes, "before");
        onChange(changesPatch(preview.changes, "after"));
        setUndo(before);
        setPreview(null);
        toast.show({
            title: say(t, "applied"),
            actions: [
                {
                    label: say(t, "undo"),
                    run: async () => {
                        onChange(before);
                        setUndo(null);
                        return say(t, "undone");
                    }
                }
            ]
        });
    };

    const pickFile = async () => {
        const accept = [".json", "application/json", ...(importSource ? [importSource.accept] : [])].join(",");
        const [file] = await chooseFiles({ accept, title: say(t, "import"), local: true, onFailed: (message) => toast.show({ title: message }) });
        if (file) await importFile(file);
    };

    const revert = () => {
        if (!undo) return;
        onChange(undo);
        setUndo(null);
        toast.show({ title: say(t, "undone") });
    };

    return (
        <section aria-label={say(t, "title")} className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-4">
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
                    <p className={cn(settingType.body, "font-medium")}>{say(t, "title")}</p>
                    <p className={settingType.hint}>{say(t, "hint")}</p>
                </div>
                <div className="flex min-w-0 flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={exportFile}>
                        <Download className="size-4 shrink-0" aria-hidden="true" />
                        {say(t, "export")}
                    </Button>
                    {official ? (
                        // One Import: a file, or the settings the import source keeps on this computer.
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button size="sm" variant="secondary" disabled={busy} aria-busy={busy}>
                                    <Upload className="size-4 shrink-0" aria-hidden="true" />
                                    {say(t, "import")}
                                    <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem onSelect={() => void importOfficial()}>
                                    <Upload className="size-3.5 shrink-0" aria-hidden="true" />
                                    {say(t, "fromSource", { source })}
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void pickFile()}>
                                    <FileUp className="size-3.5 shrink-0" aria-hidden="true" />
                                    {say(t, "fromFile")}
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    ) : (
                        <Button size="sm" variant="secondary" disabled={busy} aria-busy={busy} onClick={() => void pickFile()}>
                            <Upload className="size-4 shrink-0" aria-hidden="true" />
                            {say(t, "import")}
                        </Button>
                    )}
                    {undo ? (
                        <Button size="sm" variant="ghost" onClick={revert}>
                            <Undo2 className="size-4 shrink-0" aria-hidden="true" />
                            {say(t, "undo")}
                        </Button>
                    ) : null}
                </div>
            </div>
            {importSource?.path && !official ? <p className={cn(settingType.hint, "min-w-0 break-words")}>{say(t, "sourcePath", { source, path: importSource.path })}</p> : null}
            {chooser}
            {usesDiscord(values) ? <p className={settingType.hint}>{say(t, "discordHint")}</p> : null}
            <Dialog open={preview !== null} onOpenChange={(next) => !next && setPreview(null)}>
                <DialogContent className="max-w-lg">
                    <DialogHeader>
                        <DialogTitle className="pe-8">{preview?.source === "official" ? say(t, "previewSourceTitle", { source }) : say(t, "previewTitle")}</DialogTitle>
                        <DialogDescription>{say(t, preview && preview.changes.length > 0 ? "previewIntro" : "noChanges")}</DialogDescription>
                    </DialogHeader>
                    {preview ? (
                        <div className="flex min-w-0 flex-col gap-3">
                            {preview.changes.length > 0 ? (
                                <ul className="flex max-h-72 min-w-0 flex-col gap-1.5 overflow-y-auto overscroll-contain rounded-md border border-border p-3" aria-label={say(t, "previewIntro")}>
                                    {preview.changes.map(({ setting, before, after }) => {
                                        const label = pluginText(setting.label, locale);
                                        const group = groupLabel(setting);
                                        const was = describe(setting, before);
                                        const now = describe(setting, after);
                                        return (
                                            <li key={setting.key} className={cn(settingType.body, "flex min-w-0 flex-col")}>
                                                <span className="min-w-0 truncate font-medium" title={group ? `${group} - ${label}` : label}>
                                                    {group ? `${group}: ${label}` : label}
                                                </span>
                                                <span className={cn(settingType.hint, "min-w-0 truncate")} title={`${was} -> ${now}`}>
                                                    {say(t, "change", { before: was, after: now })}
                                                </span>
                                            </li>
                                        );
                                    })}
                                </ul>
                            ) : null}
                            {preview.unfit > 0 ? <p className={settingType.hint}>{say(t, "unfit", { count: preview.unfit })}</p> : null}
                            {preview.keptPages !== null && preview.pages > preview.keptPages ? <p className={settingType.hint}>{say(t, "pagesKept", { kept: preview.keptPages, count: preview.pages })}</p> : null}
                            {preview.dropped.length > 0 ? (
                                <section className="flex min-w-0 flex-col gap-1" aria-label={say(t, "notCarried")}>
                                    <h3 className="text-sm font-medium">{say(t, "notCarried")}</h3>
                                    <ul className={cn(settingType.hint, "flex max-h-32 min-w-0 flex-col gap-0.5 overflow-y-auto overscroll-contain")}>
                                        {preview.dropped.map(({ control, page }) => (
                                            <li key={`${page}-${control.control}-${control.slot}`} className="min-w-0 truncate" title={control.official}>
                                                {say(t, "droppedControl", {
                                                    page,
                                                    control: sayPlugins(t, `official.control.${control.control}`, { number: control.slot }),
                                                    what: control.name || control.official
                                                })}
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            ) : null}
                            {usesDiscord(Object.fromEntries(preview.changes.map((change) => [change.setting.key, change.after]))) ? <p className={settingType.hint}>{say(t, "discordHint")}</p> : null}
                        </div>
                    ) : null}
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => setPreview(null)}>
                            {say(t, "cancel")}
                        </Button>
                        <Button variant="primary" disabled={!preview || preview.changes.length === 0} onClick={apply}>
                            {say(t, "apply")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </section>
    );
}

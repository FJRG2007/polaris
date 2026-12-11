"use client";

/**
 * How a session with one computer behaves: where its sound plays and how loud,
 * the keyboard layout, whether every key goes to it, the shared clipboard, and
 * which of this computer's devices it can reach. Saved for this computer or as
 * the default for every computer without options of its own; a session already
 * open takes them on its next connection.
 */

import { useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import { unwrap, useRemoteT } from "./i18n";
import type { Unavailable } from "./engines";
import type { RemoteDesktopsKey } from "../../messages";
import { saveSessionOptionsAction } from "../actions/session-options";
import { KEYBOARD_LAYOUTS, REDIRECTIONS, type AudioMode, type SessionOptions } from "../model/session-options";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, SegmentedControl, Select, SettingRow, Slider, Switch } from "@polaris/ui";

type Scope = "computer" | "default";
type Source = "computer" | "default" | "none";

const same = (a: SessionOptions, b: SessionOptions) =>
    a.audio === b.audio && a.volume === b.volume && a.keyboardLayout === b.keyboardLayout && a.keyboardCapture === b.keyboardCapture && a.clipboard === b.clipboard;

export function SessionOptionsDialog({
    computerId,
    name,
    options,
    source,
    unavailable,
    protocol,
    onOpenChange,
    onSaved
}: {
    computerId: string;
    name: string;
    options: SessionOptions;
    source: Source;
    /** What the open session's engine could not do; empty when none is open. */
    unavailable: readonly Unavailable[];
    /** The open or opening session's protocol, or null before one is known. */
    protocol: "rdp" | "vnc" | null;
    onOpenChange: (open: boolean) => void;
    onSaved: (answer: { options: SessionOptions; source: Source }) => void;
}) {
    const t = useRemoteT();
    const [draft, setDraft] = useState<SessionOptions>(options);
    const initialScope: Scope = source === "default" ? "default" : "computer";
    const [scope, setScope] = useState<Scope>(initialScope);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const set = <K extends keyof SessionOptions>(key: K, value: SessionOptions[K]) => setDraft((current) => ({ ...current, [key]: value }));
    // Saving the same options to where they already live changes nothing; to the other place it does.
    const dirty = !same(draft, options) || scope !== initialScope || source === "none";
    const vnc = protocol === "vnc";

    const save = async () => {
        if (!dirty || saving) return;
        setSaving(true);
        setError(null);
        try {
            onSaved(await unwrap(() => saveSessionOptionsAction({ computerId, scope, options: draft }), t("errors.generic")));
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("errors.generic"));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Dialog open onOpenChange={onOpenChange}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{t("session.options.title", { name })}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <SettingRow
                        id="session-audio"
                        label={t("session.options.audio")}
                        hint={vnc ? t("session.options.vncAudio") : undefined}
                        error={unavailable.includes("audio") ? t("session.options.unavailable.audio") : undefined}
                    >
                        <SegmentedControl<AudioMode>
                            size="sm"
                            value={draft.audio}
                            onValueChange={(value) => set("audio", value)}
                            aria-label={t("session.options.audio")}
                            options={[
                                { value: "here", label: t("session.options.audioHere") },
                                { value: "off", label: t("session.options.audioOff") }
                            ]}
                        />
                    </SettingRow>
                    <SettingRow id="session-volume" label={t("session.options.volume")}>
                        <Slider
                            className="w-48 max-w-full"
                            value={draft.volume}
                            min={0}
                            max={100}
                            step={5}
                            disabled={draft.audio === "off"}
                            onValueChange={(value) => set("volume", value)}
                            format={(value) => `${value}%`}
                        />
                    </SettingRow>
                    <SettingRow
                        id="session-layout"
                        label={t("session.options.layout")}
                        hint={t("session.options.layoutHint")}
                        error={unavailable.includes("keyboardLayout") ? t("session.options.unavailable.keyboardLayout") : undefined}
                    >
                        <Select
                            className="w-56 max-w-full"
                            value={String(draft.keyboardLayout)}
                            onValueChange={(value) => set("keyboardLayout", Number(value))}
                            aria-label={t("session.options.layout")}
                            options={KEYBOARD_LAYOUTS.map((layout) => ({
                                value: String(layout.id),
                                label: layout.id === 0 ? t("session.options.layoutServer") : layout.label
                            }))}
                        />
                    </SettingRow>
                    <SettingRow id="session-capture" label={t("session.options.capture")} hint={t("session.options.captureHint")}>
                        <Switch
                            checked={draft.keyboardCapture}
                            onChange={(value) => set("keyboardCapture", value)}
                            aria-label={t("session.options.capture")}
                            aria-describedby="session-capture-hint"
                        />
                    </SettingRow>
                    <SettingRow id="session-clipboard" label={t("session.options.clipboard")} hint={t("session.options.clipboardHint")}>
                        <Switch
                            checked={draft.clipboard}
                            onChange={(value) => set("clipboard", value)}
                            aria-label={t("session.options.clipboard")}
                            aria-describedby="session-clipboard-hint"
                        />
                    </SettingRow>
                    <section className="flex min-w-0 flex-col gap-2" aria-labelledby="session-redirections">
                        <h3 id="session-redirections" className="text-[0.8125rem] text-foreground">
                            {t("session.options.redirections")}
                        </h3>
                        <ul className="flex min-w-0 flex-col gap-1.5">
                            {REDIRECTIONS.map((item) => {
                                const offered = item.supported && (protocol === null || (item.protocols as readonly string[]).includes(protocol));
                                const label = t(`session.options.redirect.${item.id}` as RemoteDesktopsKey);
                                const why = item.supported
                                    ? offered
                                        ? null
                                        : t("session.options.notOnVnc")
                                    : t(`session.options.unsupported.${item.reason}` as RemoteDesktopsKey);
                                return (
                                    <li key={item.id} className="flex min-w-0 items-start gap-2">
                                        {offered ? (
                                            <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                                        ) : (
                                            <X className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                                        )}
                                        <div className="flex min-w-0 flex-col">
                                            <span className="break-words text-[0.8125rem]">
                                                {label}
                                                <span className="sr-only">
                                                    {" - "}
                                                    {offered ? t("session.options.available") : t("session.options.notAvailable")}
                                                </span>
                                            </span>
                                            {why ? <span className="break-words text-[0.6875rem] leading-snug text-foreground-subtle">{why}</span> : null}
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                    <SettingRow id="session-scope" label={t("session.options.scope.label")} hint={t("session.options.scope.hint")}>
                        <SegmentedControl<Scope>
                            size="sm"
                            value={scope}
                            onValueChange={setScope}
                            aria-label={t("session.options.scope.label")}
                            options={[
                                { value: "computer", label: t("session.options.scope.computer") },
                                { value: "default", label: t("session.options.scope.default") }
                            ]}
                        />
                    </SettingRow>
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                        {t("form.cancel")}
                    </Button>
                    <Button onClick={() => void save()} aria-disabled={!dirty || saving} className={!dirty ? "opacity-60" : undefined}>
                        {saving ? <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden /> : null}
                        {t("session.options.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

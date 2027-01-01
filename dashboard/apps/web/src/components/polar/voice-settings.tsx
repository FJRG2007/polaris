"use client";

/**
 * How this person's calls sound and listen: the model, its voice (heard before
 * it is picked, where its speech API has it), speed, language, hands-free or
 * push to talk, and captions. Stored per person; a change applies to the call
 * that is open.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Loader2, Play, Settings2 } from "lucide-react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import * as voice from "@/lib/polar/voice-models";
import {
    Button,
    Checkbox,
    cn,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    SegmentedControl
} from "@polaris/ui";

export interface VoicePrefs {
    settings: voice.VoiceSettings;
    /** The providers the person's own key can call on. */
    providers: readonly string[];
    /** False until the stored settings have been read. */
    loaded: boolean;
    change: (patch: voice.VoiceSettingsPatch) => void;
    /** The last change could not be stored; it still applies to this call. */
    unsaved: boolean;
}

/** The stored settings, changed at once on screen and stored behind it. */
export function useVoicePrefs(): VoicePrefs {
    const [settings, setSettings] = useState(voice.DEFAULT_VOICE_SETTINGS);
    const [providers, setProviders] = useState<readonly string[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [unsaved, setUnsaved] = useState(false);

    useEffect(() => {
        let gone = false;
        void fetch("/api/polar/voice/settings")
            .then((response) =>
                response.ok ? (response.json() as Promise<voice.VoiceSetup>) : null
            )
            .catch(() => null)
            .then((setup) => {
                if (gone) return;
                if (setup?.settings) setSettings(voice.voiceSettingsSchema.parse(setup.settings));
                if (Array.isArray(setup?.providers)) setProviders(setup.providers);
                setLoaded(true);
            });
        return () => {
            gone = true;
        };
    }, []);

    const change = useCallback((patch: voice.VoiceSettingsPatch) => {
        setSettings((current) => voice.patchVoiceSettings(current, patch));
        setUnsaved(false);
        void fetch("/api/polar/voice/settings", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch)
        })
            .then((response) => {
                if (!response.ok) setUnsaved(true);
            })
            .catch(() => setUnsaved(true));
    }, []);

    return { settings, providers, loaded, change, unsaved };
}

/** A BCP 47 tag as the reader's language names it. */
function languageName(locale: string, tag: string): string {
    try {
        return new Intl.DisplayNames([locale], { type: "language" }).of(tag) ?? tag;
    } catch {
        return tag;
    }
}

function usePreview(lang: string) {
    const [playing, setPlaying] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    const audio = useRef<HTMLAudioElement | null>(null);
    const stop = () => {
        audio.current?.pause();
        audio.current = null;
        setPlaying(null);
    };
    useEffect(() => () => audio.current?.pause(), []);
    const play = async (model: voice.VoiceModel, name: string) => {
        stop();
        setFailed(false);
        setPlaying(name);
        try {
            const response = await fetch("/api/polar/voice/preview", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ model: model.id, voice: name, lang })
            });
            if (!response.ok) throw new Error(String(response.status));
            const url = URL.createObjectURL(await response.blob());
            const player = new Audio(url);
            audio.current = player;
            player.onended = () => {
                URL.revokeObjectURL(url);
                setPlaying(null);
            };
            await player.play();
        } catch {
            setFailed(true);
            setPlaying(null);
        }
    };
    return { play, playing, failed };
}

function Picker({
    label,
    value,
    options,
    onPick
}: {
    label: string;
    value: string;
    options: ReadonlyArray<{ id: string; label: string }>;
    onPick: (id: string) => void;
}) {
    const current = options.find((option) => option.id === value)?.label ?? value;
    return (
        <div className="flex min-w-0 items-center justify-between gap-3">
            <span className="shrink-0 text-sm text-foreground">{label}</span>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button
                        type="button"
                        variant="secondary"
                        aria-label={`${label}: ${current}`}
                        className="min-w-0 max-w-64"
                    >
                        <span className="truncate" title={current}>
                            {current}
                        </span>
                        <ChevronDown />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    align="end"
                    className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto overscroll-contain"
                >
                    {options.map((option) => (
                        <DropdownMenuItem key={option.id} onSelect={() => onPick(option.id)}>
                            <Check
                                className={cn(
                                    "size-3.5",
                                    option.id === value ? "opacity-100" : "opacity-0"
                                )}
                            />
                            <span className="min-w-0 truncate" title={option.label}>
                                {option.label}
                            </span>
                        </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
}

/** The settings button of a call and its dialog. `model` is the one the call is
 *  on, null for a call by transcription. */
export function VoiceSettingsButton({
    prefs,
    model
}: {
    prefs: VoicePrefs;
    model: voice.VoiceModel | null;
}) {
    const t = useTranslations("polar");
    const locale = useLocale();
    const [open, setOpen] = useState(false);
    const preview = usePreview(prefs.settings.language || locale);
    const { settings, change } = prefs;
    const models = voice.VOICE_MODELS.filter((entry) => prefs.providers.includes(entry.provider));
    const spoken = model ? voice.voiceFor(model, settings) : "";
    // By transcription only the speed of the playback is this side's to set.
    const speeds = model ? model.speeds : voice.VOICE_SPEEDS;

    return (
        <>
            <Button
                type="button"
                variant="secondary"
                size="icon"
                className="size-10 shrink-0 rounded-full"
                aria-label={t("voice.settings.title")}
                title={t("voice.settings.title")}
                onClick={() => setOpen(true)}
            >
                <Settings2 />
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("voice.settings.title")}</DialogTitle>
                    </DialogHeader>
                    <div className="flex min-w-0 flex-col gap-4">
                        {model ? (
                            <Picker
                                label={t("voice.settings.model")}
                                value={model.id}
                                options={models}
                                onPick={(id) => change({ model: id })}
                            />
                        ) : null}
                        {model && model.voices.length > 0 ? (
                            <div className="flex min-w-0 flex-col gap-1.5">
                                <span className="text-sm text-foreground">
                                    {t("voice.settings.voice")}
                                </span>
                                <div className="grid max-h-48 grid-cols-2 gap-1 overflow-y-auto overscroll-contain sm:grid-cols-3">
                                    {model.voices.map((id) => (
                                        <span key={id} className="flex min-w-0 items-center">
                                            <Button
                                                type="button"
                                                variant={id === spoken ? "primary" : "secondary"}
                                                size="sm"
                                                aria-pressed={id === spoken}
                                                className="min-w-0 flex-1 justify-start"
                                                onClick={() =>
                                                    change({
                                                        voice: { model: model.id, voice: id }
                                                    })
                                                }
                                            >
                                                <span
                                                    className="truncate"
                                                    title={voice.voiceName(id)}
                                                >
                                                    {voice.voiceName(id)}
                                                </span>
                                            </Button>
                                            {model.previews(id) ? (
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    aria-label={t("voice.settings.preview", {
                                                        voice: voice.voiceName(id)
                                                    })}
                                                    title={t("voice.settings.preview", {
                                                        voice: voice.voiceName(id)
                                                    })}
                                                    onClick={() => void preview.play(model, id)}
                                                >
                                                    {preview.playing === id ? (
                                                        <Loader2 className="motion-safe:animate-spin" />
                                                    ) : (
                                                        <Play />
                                                    )}
                                                </Button>
                                            ) : null}
                                        </span>
                                    ))}
                                </div>
                                {preview.failed ? (
                                    <p role="alert" className="text-xs text-danger-ink">
                                        {t("voice.settings.previewFailed")}
                                    </p>
                                ) : null}
                            </div>
                        ) : null}
                        {speeds.length > 0 ? (
                            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                                <span className="text-sm text-foreground">
                                    {t("voice.settings.speed")}
                                </span>
                                <SegmentedControl
                                    aria-label={t("voice.settings.speed")}
                                    value={String(settings.speed)}
                                    onValueChange={(value) => change({ speed: Number(value) })}
                                    options={speeds.map((speed) => ({
                                        value: String(speed),
                                        label: `${speed}x`
                                    }))}
                                />
                            </div>
                        ) : null}
                        <Picker
                            label={t("voice.settings.language")}
                            value={settings.language}
                            options={[
                                { id: "", label: t("voice.settings.languageAuto") },
                                ...voice.VOICE_LANGUAGES.map((tag) => ({
                                    id: tag,
                                    label: languageName(locale, tag)
                                }))
                            ]}
                            onPick={(id) =>
                                change({ language: id as voice.VoiceSettings["language"] })
                            }
                        />
                        {model?.protocol === "elevenlabs" ? null : (
                            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                                <span className="text-sm text-foreground">
                                    {t("voice.settings.talking")}
                                </span>
                                <SegmentedControl
                                    aria-label={t("voice.settings.talking")}
                                    value={settings.handsFree ? "free" : "push"}
                                    onValueChange={(value) =>
                                        change({ handsFree: value === "free" })
                                    }
                                    options={[
                                        { value: "free", label: t("voice.settings.handsFree") },
                                        { value: "push", label: t("voice.settings.push") }
                                    ]}
                                />
                            </div>
                        )}
                        <label className="flex min-w-0 items-center gap-2 text-sm text-foreground">
                            <Checkbox
                                checked={settings.captions}
                                onChange={(event) => change({ captions: event.target.checked })}
                            />
                            {t("voice.settings.captions")}
                        </label>
                        {prefs.unsaved ? (
                            <p role="alert" className="text-xs text-danger-ink">
                                {t("voice.settings.unsaved")}
                            </p>
                        ) : null}
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}

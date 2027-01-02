"use client";

/**
 * The person's settings for Polar on their computer, the same form in Polar's
 * settings and in the floating bar. Each change is shown at once, saved behind
 * it and put back if the server refuses.
 */

import { useEffect, useState } from "react";
import { Button, Checkbox, Textarea } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    COMPUTER_INSTRUCTIONS_MAX,
    DEFAULT_COMPUTER_SETTINGS,
    POINTER_SPEEDS,
    readComputerSettings,
    type ComputerSettings
} from "@/lib/polar/computer-settings";

const URL = "/api/polar/computer/settings";

/** The stored settings, and one way to change them. */
export function useComputerSettings() {
    const [settings, setSettings] = useState<ComputerSettings>(DEFAULT_COMPUTER_SETTINGS);
    const [loaded, setLoaded] = useState(false);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let cancelled = false;
        void fetch(URL)
            .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
            .then((body: unknown) => {
                if (cancelled) return;
                setSettings(readComputerSettings(body));
                setLoaded(true);
            })
            .catch(() => !cancelled && setFailed(true));
        return () => {
            cancelled = true;
        };
    }, []);

    const change = (patch: Partial<ComputerSettings>) => {
        const before = settings;
        setSettings((current) => ({ ...current, ...patch }));
        setFailed(false);
        void fetch(URL, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) })
            .then((response) => {
                if (!response.ok) throw new Error(String(response.status));
            })
            .catch(() => {
                setSettings(before);
                setFailed(true);
            });
    };

    return { settings, loaded, failed, change };
}

export function ComputerSettingsForm({ state }: { state: ReturnType<typeof useComputerSettings> }) {
    const t = useTranslations("polar");
    const { settings, loaded, failed, change } = state;
    const [instructions, setInstructions] = useState(settings.instructions);
    useEffect(() => setInstructions(settings.instructions), [settings.instructions]);

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground">
                {t("computer.settings.instructions")}
                <Textarea
                    value={instructions}
                    maxLength={COMPUTER_INSTRUCTIONS_MAX}
                    disabled={!loaded}
                    placeholder={t("computer.settings.instructionsHint")}
                    onChange={(event) => setInstructions(event.target.value)}
                    onBlur={() => instructions.trim() !== settings.instructions && change({ instructions: instructions.trim() })}
                />
            </label>
            <fieldset className="flex min-w-0 flex-col gap-1.5">
                <legend className="text-sm font-medium text-foreground">{t("computer.settings.pointer")}</legend>
                <div className="flex flex-wrap gap-2">
                    {POINTER_SPEEDS.map((speed) => (
                        <Button
                            key={speed}
                            type="button"
                            size="sm"
                            variant={settings.pointer === speed ? "primary" : "secondary"}
                            aria-pressed={settings.pointer === speed}
                            disabled={!loaded}
                            onClick={() => change({ pointer: speed })}
                        >
                            {t(`computer.settings.speeds.${speed}`)}
                        </Button>
                    ))}
                </div>
            </fieldset>
            {(["remember", "restoreFocus"] as const).map((key) => (
                <label key={key} className="flex min-w-0 items-center gap-2 text-sm text-foreground">
                    <Checkbox checked={settings[key]} disabled={!loaded} onChange={(event) => change({ [key]: event.target.checked })} />
                    <span className="min-w-0">{t(`computer.settings.${key}`)}</span>
                </label>
            ))}
            {failed ? <p className="text-xs text-danger-ink">{t("computer.settings.failed")}</p> : null}
        </div>
    );
}

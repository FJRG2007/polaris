"use client";

import * as ui from "@polaris/ui";
import { Fragment, useState } from "react";
import { THEME_TEXT_MAX, isLightColor, readTerminalTheme } from "@/lib/terminal-theme-import";
import * as prefs from "@/lib/terminal-prefs";
import { TERMINAL_THEMES } from "@/lib/terminal-themes";
import { useTranslations } from "@/components/i18n/i18n-provider";

const SWITCHES = [
    "blink",
    "copyOnSelect",
    "trimCopy",
    "rightClickPaste",
    "optionIsMeta",
    "programCopy"
] as const;

export function TerminalSettingsDialog({
    open,
    onOpenChange,
    value,
    onChange
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    value: prefs.TerminalPrefs;
    onChange: (patch: Partial<prefs.TerminalPrefs>) => void;
}) {
    const t = useTranslations("common");
    const [pasted, setPasted] = useState("");
    const [unread, setUnread] = useState(false);
    const themes = TERMINAL_THEMES.filter((one) => one !== "own" || value.ownTheme);
    /** Uses the pasted colors in the mode they suit. */
    const bring = () => {
        const ownTheme = readTerminalTheme(pasted);
        setUnread(!ownTheme);
        if (!ownTheme) return;
        setPasted("");
        onChange({ ownTheme, [isLightColor(ownTheme.background) ? "themeLight" : "themeDark"]: "own" });
    };
    const row = "flex min-w-0 flex-wrap items-center justify-between gap-2";
    const choice = <T extends string | number>(
        name: "themeDark" | "themeLight" | "family" | "cursor" | "scrollback" | "lineHeight",
        values: readonly T[],
        label: (one: T) => string
    ) => (
        <div className={row}>
            <span className="min-w-0">{t(`terminal.settings.${name}`)}</span>
            <ui.Select
                aria-label={t(`terminal.settings.${name}`)}
                className="w-48 max-w-full"
                value={String(value[name])}
                options={values.map((one) => ({ value: String(one), label: label(one) }))}
                onValueChange={(next) =>
                    onChange({
                        [name]: typeof values[0] === "number" ? Number(next) : next
                    } as Partial<prefs.TerminalPrefs>)
                }
            />
        </div>
    );
    return (
        <ui.Dialog open={open} onOpenChange={onOpenChange}>
            <ui.DialogContent className="max-h-[85dvh] overflow-y-auto overscroll-contain">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("terminal.settings.title")}</ui.DialogTitle>
                    <ui.DialogDescription>{t("terminal.settings.hint")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex flex-col gap-3 text-sm">
                    {(["themeDark", "themeLight"] as const).map((name) => (
                        <Fragment key={name}>
                            {choice(name, themes, (one) =>
                                t(`terminal.settings.themes.${one}`)
                            )}
                        </Fragment>
                    ))}
                    <div className="flex flex-col gap-2">
                        <ui.Textarea
                            value={pasted}
                            rows={3}
                            maxLength={THEME_TEXT_MAX}
                            spellCheck={false}
                            className="font-mono text-xs"
                            aria-label={t("terminal.settings.import")}
                            placeholder={t("terminal.settings.importHint")}
                            onChange={(event) => {
                                setPasted(event.target.value);
                                setUnread(false);
                            }}
                        />
                        <div className={row}>
                            <span role="status" className="min-w-0 flex-1 text-danger-ink">
                                {unread ? t("terminal.settings.importFailed") : null}
                            </span>
                            <ui.Button type="button" size="sm" disabled={!pasted.trim()} onClick={bring}>
                                {t("terminal.settings.importUse")}
                            </ui.Button>
                        </div>
                    </div>
                    {choice("family", prefs.TERMINAL_FAMILIES, (one) =>
                        t(`terminal.settings.families.${one}`)
                    )}
                    {choice("cursor", prefs.TERMINAL_CURSORS, (one) =>
                        t(`terminal.settings.cursors.${one}`)
                    )}
                    {choice("lineHeight", prefs.TERMINAL_LINE_HEIGHTS, (one) => String(one))}
                    {choice("scrollback", prefs.TERMINAL_SCROLLBACK, (one) =>
                        t("terminal.settings.lines", { count: Number(one) })
                    )}
                    {SWITCHES.map((name) => (
                        <div key={name} className={row}>
                            <span className="min-w-0 flex-1">{t(`terminal.settings.${name}`)}</span>
                            <ui.Switch
                                aria-label={t(`terminal.settings.${name}`)}
                                checked={value[name]}
                                onChange={(next) => onChange({ [name]: next })}
                            />
                        </div>
                    ))}
                </div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

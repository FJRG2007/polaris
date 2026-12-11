"use client";

/**
 * A product's or category's name (and description) in the languages the
 * digital menu offers, as one section of the form like the recipe's: its name,
 * how many languages it has (or what the menu shows with none), and the button
 * that adds one. A language is removed with its own button; a field left empty
 * shows the original text on the menu.
 */

import { useId, useState } from "react";
import { Languages, Plus, X } from "lucide-react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Input, LanguageFlag, SettingRow, Textarea, cn, settingType } from "@polaris/ui";
import { DESCRIPTION_MAX, MENU_LANGUAGES, NAME_MAX, type MenuLanguage, type MenuTranslations } from "../model/menu-translations";
import { useHospitalityLocale, useHospitalityT } from "./i18n";
import { Field } from "./menu-screen";
import { TOUCH } from "./touch";

/** A language's name in the reader's language ("French" / "francés"); the code when the browser cannot tell. */
export function languageName(code: MenuLanguage, locale: string): string {
    try {
        return new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
    } catch {
        return code;
    }
}

export function TranslationsField(props: { value: MenuTranslations; onChange: (value: MenuTranslations) => void; description?: boolean }) {
    const t = useHospitalityT();
    const locale = useHospitalityLocale();
    const id = useId();
    const shownAtFirst = MENU_LANGUAGES.filter((l) => props.value[l] !== undefined);
    /** Languages opened in this form, typed in or not yet. */
    const [open, setOpen] = useState<MenuLanguage[]>(shownAtFirst);
    const missing = MENU_LANGUAGES.filter((l) => !open.includes(l));
    const set = (language: MenuLanguage, field: "name" | "description", text: string) => {
        const before = props.value[language] ?? { name: "", description: "" };
        props.onChange({ ...props.value, [language]: { ...before, [field]: text } });
    };
    const remove = (language: MenuLanguage) => {
        setOpen(open.filter((l) => l !== language));
        const next = { ...props.value };
        delete next[language];
        props.onChange(next);
    };
    const add = (language: MenuLanguage) => setOpen(MENU_LANGUAGES.filter((l) => l === language || open.includes(l)));
    return (
        <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-3" aria-labelledby={`${id}-label`} data-translations>
            <SettingRow
                id={id}
                icon={<Languages aria-hidden />}
                label={<span className="font-medium">{t("translations.title")}</span>}
                hint={open.length > 0 ? t("translations.count", { count: open.length }) : t("translations.empty")}
            >
                {missing.length > 0 ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button type="button" variant="outline" className={TOUCH}>
                                <Plus aria-hidden /> {t("translations.add")}
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            {missing.map((l) => (
                                <DropdownMenuItem key={l} className={TOUCH} onSelect={() => add(l)}>
                                    <LanguageFlag tag={l} className="shrink-0" />
                                    <span className="truncate capitalize">{languageName(l, locale)}</span>
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : null}
            </SettingRow>
            {open.length > 0 ? <p className={settingType.hint}>{t("translations.hint")}</p> : null}
            {open.map((language) => {
                const name = languageName(language, locale);
                const entry = props.value[language];
                return (
                    <div key={language} role="group" aria-label={name} className="flex min-w-0 flex-col gap-3 border-t border-border pt-3" lang={language}>
                        <div className="flex min-w-0 items-center gap-2">
                            <LanguageFlag tag={language} className="shrink-0" />
                            <span className="min-w-0 flex-1 truncate text-sm font-medium capitalize" title={name}>{name}</span>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className={cn("shrink-0", TOUCH)}
                                aria-label={t("translations.remove", { language: name })}
                                title={t("translations.remove", { language: name })}
                                onClick={() => remove(language)}
                            >
                                <X aria-hidden />
                            </Button>
                        </div>
                        <Field label={t("translations.name", { language: name })}>
                            <Input value={entry?.name ?? ""} onChange={(e) => set(language, "name", e.target.value)} maxLength={NAME_MAX} />
                        </Field>
                        {props.description ? (
                            <Field label={t("translations.description", { language: name })}>
                                <Textarea value={entry?.description ?? ""} onChange={(e) => set(language, "description", e.target.value)} maxLength={DESCRIPTION_MAX} rows={2} />
                            </Field>
                        ) : null}
                    </div>
                );
            })}
        </section>
    );
}

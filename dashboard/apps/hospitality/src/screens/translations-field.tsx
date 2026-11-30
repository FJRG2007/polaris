"use client";

/**
 * A product's or category's name (and description) in the languages the
 * digital menu offers, folded away under one line ("Translations - 2
 * languages") so the form stays short for a venue that never needs it. A
 * language is added from the list of the ones not there yet and removed with
 * its own button; a field left empty shows the original text on the menu.
 */

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button, Input, Select, Textarea, cn } from "@polaris/ui";
import { DESCRIPTION_MAX, MENU_LANGUAGES, NAME_MAX, type MenuLanguage, type MenuTranslations } from "../model/menu-translations";
import { useHospitalityLocale, useHospitalityT } from "./i18n";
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
    const shownAtFirst = MENU_LANGUAGES.filter((l) => props.value[l] !== undefined);
    /** Languages opened in this form, typed in or not yet. */
    const [open, setOpen] = useState<MenuLanguage[]>(shownAtFirst);
    const missing = MENU_LANGUAGES.filter((l) => !open.includes(l));
    const [adding, setAdding] = useState<MenuLanguage | "">("");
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
    const add = (language: MenuLanguage) => {
        setOpen(MENU_LANGUAGES.filter((l) => l === language || open.includes(l)));
        setAdding("");
    };
    return (
        <details className="rounded-md border border-border">
            <summary className={cn("flex cursor-pointer items-center justify-between gap-2 px-3 text-sm", TOUCH)}>
                <span className="font-medium">{t("translations.title")}</span>
                <span className="truncate text-muted-foreground">{t("translations.count", { count: open.length })}</span>
            </summary>
            <div className="flex min-w-0 flex-col gap-3 border-t border-border p-3">
                <p className="text-xs text-muted-foreground">{t("translations.hint")}</p>
                {open.map((language) => {
                    const name = languageName(language, locale);
                    const entry = props.value[language];
                    return (
                        <div key={language} role="group" aria-label={name} className="flex min-w-0 flex-col gap-2" lang={language}>
                            <div className="flex min-w-0 items-center justify-between gap-2">
                                <span className="truncate text-sm font-medium capitalize" title={name}>{name}</span>
                                <Button type="button" variant="ghost" size="icon" className={TOUCH} aria-label={t("translations.remove", { language: name })} title={t("translations.remove", { language: name })} onClick={() => remove(language)}>
                                    <X aria-hidden />
                                </Button>
                            </div>
                            <Input value={entry?.name ?? ""} onChange={(e) => set(language, "name", e.target.value)} maxLength={NAME_MAX} aria-label={t("translations.name", { language: name })} placeholder={t("translations.name", { language: name })} />
                            {props.description ? (
                                <Textarea
                                    value={entry?.description ?? ""}
                                    onChange={(e) => set(language, "description", e.target.value)}
                                    maxLength={DESCRIPTION_MAX}
                                    rows={2}
                                    aria-label={t("translations.description", { language: name })}
                                    placeholder={t("translations.description", { language: name })}
                                />
                            ) : null}
                        </div>
                    );
                })}
                {missing.length > 0 ? (
                    <div className="flex min-w-0 items-center gap-2">
                        <Select
                            aria-label={t("translations.add")}
                            placeholder={t("translations.add")}
                            value={adding}
                            onValueChange={(code) => add(code as MenuLanguage)}
                            options={missing.map((l) => ({ value: l, label: languageName(l, locale) }))}
                        />
                        <Plus aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    </div>
                ) : null}
            </div>
        </details>
    );
}

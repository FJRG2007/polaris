"use client";

/** The language words or questions come in, whatever the interface speaks. */

import { useArcadeT } from "../../i18n";
import { SegmentedControl } from "@polaris/ui";

export type Language = "auto" | "en" | "es";

export function LanguagePick({
    value,
    words,
    onChange
}: {
    value: Language;
    /** A word game may follow its opener; questions are in one language. */
    words: boolean;
    onChange: (language: Language) => void;
}) {
    const t = useArcadeT();
    const label = words ? t("party.language.words") : t("party.language.questions");
    const offered: readonly Language[] = words ? ["auto", "en", "es"] : ["en", "es"];
    return (
        <div className="flex min-w-0 max-w-full flex-col items-center gap-1" data-language-pick>
            <p className="text-base font-semibold">{label}</p>
            <SegmentedControl
                value={value}
                onValueChange={(next) => onChange(next as Language)}
                options={offered.map((each) => ({
                    value: each,
                    label: t(`party.language.${each}`)
                }))}
            />
        </div>
    );
}

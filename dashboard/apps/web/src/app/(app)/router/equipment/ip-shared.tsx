"use client";

/** What the DNS, Internet and Connections panels share: an error in words, a row switch. */

import * as ui from "@polaris/ui";
import type { ZodError } from "zod";
import { useTranslations } from "@/components/i18n/i18n-provider";

type Translate = ReturnType<typeof useTranslations>;

const KNOWN = [
    "badAddress",
    "badName",
    "badTtl",
    "badUrl",
    "badCache",
    "tooMany",
    "tooLong",
    "badText",
    "badInterface",
    "needsInterfaces",
    "sameInterface"
];

/** The first problem a schema found at `path`, said in the reader's words; empty when none. */
export function issueAt(t: Translate, error: ZodError | undefined, path: string): string {
    const found = error?.issues.find((one) => one.path.join(".") === path);
    if (!found) return "";
    return t(`ipServices.fieldErrors.${KNOWN.includes(found.message) ? found.message : "invalid"}`);
}

/** A setting with its sentence and an on/off switch beside it. */
export function SwitchRow({
    label,
    hint,
    value,
    disabled,
    onChange
}: {
    label: string;
    hint: string;
    value: boolean;
    disabled?: boolean;
    onChange: (value: boolean) => void;
}) {
    return (
        <div className="flex min-w-0 items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{label}</p>
                <p className="text-xs text-muted-foreground">{hint}</p>
            </div>
            <ui.Switch checked={value} onChange={onChange} disabled={disabled} aria-label={label} />
        </div>
    );
}

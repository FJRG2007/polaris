"use client";

/**
 * The button under something that had a value masked: shows it, and hides it
 * again. Only given to whoever started the session; anybody else received it
 * already masked.
 */

import { Eye, EyeOff } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** `masked` until the person asks for `raw`. The two are the same object when
 *  nothing was masked. */
export function useReveal<T>(
    raw: T,
    masked: T,
    canReveal: boolean
): { value: T; shown: boolean; toggle: ReactNode } {
    const t = useTranslations("polar");
    const [shown, setShown] = useState(false);
    if (raw === masked || !canReveal) return { value: masked, shown: false, toggle: null };
    const Icon = shown ? EyeOff : Eye;
    return {
        value: shown ? raw : masked,
        shown,
        toggle: (
            <button
                type="button"
                aria-pressed={shown}
                onClick={() => setShown(!shown)}
                className="inline-flex min-h-6 items-center gap-1 self-start rounded px-1 text-xs text-muted-foreground hover:bg-card-hover hover:text-foreground [@media(pointer:coarse)]:min-h-11"
            >
                <Icon className="size-3.5" aria-hidden />
                {t(shown ? "code.masked.hide" : "code.masked.show")}
            </button>
        )
    };
}

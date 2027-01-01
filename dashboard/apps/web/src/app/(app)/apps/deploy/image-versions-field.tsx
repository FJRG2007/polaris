"use client";

/** Which versions of its image a service moves to by itself: the tag it runs, or
 *  every version under a pattern. Saving says which one is the newest now. */

import { useState } from "react";
import { Button, Input } from "@polaris/ui";
import { Loader2 } from "lucide-react";
import { tagPatternSchema } from "@/lib/deploy/tags";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { setImageVersionsAction } from "./deploy-behaviour-actions";

export function ImageVersionsField({
    applicationId,
    tag,
    saved,
    disabled,
    onSaved
}: {
    applicationId: string;
    /** The tag it runs now. */
    tag: string;
    saved: string | null;
    disabled: boolean;
    onSaved: (versions: string | null) => void;
}) {
    const t = useTranslations("deployService");
    const [value, setValue] = useState(saved ?? "");
    const [saving, setSaving] = useState(false);
    const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
    const typed = value.trim();
    const parsed = typed === "" ? null : tagPatternSchema.safeParse(typed);
    const wrong = parsed !== null && !parsed.success;
    const next = parsed?.success ? parsed.data : null;
    const dirty = !wrong && next !== (saved ?? null);

    async function save(): Promise<void> {
        if (!dirty || saving) return;
        setSaving(true);
        setNote(null);
        const result = await setImageVersionsAction(applicationId, typed).catch(() => ({
            error: t("behaviour.imageVersionsFailed")
        }));
        setSaving(false);
        if (result.error !== undefined) {
            setNote({ text: result.error, bad: true });
            return;
        }
        onSaved(next);
        if (next === null || !("readable" in result)) return;
        setNote(
            !result.readable
                ? { text: t("behaviour.imageVersionsUnread"), bad: true }
                : result.newest
                  ? { text: t("behaviour.imageVersionsNewest", { version: result.newest }), bad: false }
                  : { text: t("behaviour.imageVersionsNone"), bad: true }
        );
    }

    return (
        <form
            className="flex flex-col gap-1.5"
            onSubmit={(event) => {
                event.preventDefault();
                void save();
            }}
        >
            <label htmlFor="image-versions" className="text-xs font-medium">
                {t("behaviour.imageVersions")}
            </label>
            <div className="flex flex-wrap items-center gap-2">
                <Input
                    id="image-versions"
                    value={value}
                    onChange={(event) => {
                        setValue(event.target.value);
                        setNote(null);
                    }}
                    placeholder={t("behaviour.imageVersionsPlaceholder", { tag })}
                    disabled={disabled}
                    aria-invalid={wrong}
                    aria-describedby="image-versions-note"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-8 min-w-0 flex-[1_1_12rem]"
                />
                <Button type="submit" size="sm" variant="outline" disabled={disabled || !dirty || saving}>
                    {saving && <Loader2 className="size-4 animate-spin" />}
                    {t("behaviour.imageVersionsSave")}
                </Button>
            </div>
            <p
                id="image-versions-note"
                aria-live="polite"
                className={
                    wrong || note?.bad ? "text-xs text-danger-ink" : "text-xs text-muted-foreground"
                }
            >
                {wrong
                    ? t("behaviour.imageVersionsInvalid")
                    : (note?.text ?? t("behaviour.imageVersionsHint"))}
            </p>
        </form>
    );
}

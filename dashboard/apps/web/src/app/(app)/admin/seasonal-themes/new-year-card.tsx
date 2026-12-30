"use client";

/**
 * The New Year moment as the operator shapes it: the year's lettering, its two
 * colors and a line of their own, checked as they are typed against the schema
 * the server saves by. Either half can be previewed for any year, with what is
 * on screen now, saved or not.
 */

import * as core from "@polaris/core";
import { saveNewYearDesignAction, setNewYearChipAction } from "./seasonal-actions";
import { NewYearArt } from "@/components/seasonal/new-year-art";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useState, useTransition } from "react";
import { NewYearOverlay } from "@/components/seasonal/new-year-overlay";
import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    cn,
    ColorField,
    Input,
    Select,
    settingType,
    Switch
} from "@polaris/ui";

/** How many seconds the previewed countdown runs before its greeting. */
const PREVIEW_SECONDS = 10;

export function NewYearAdminCard({
    initial,
    initialChip
}: {
    initial: core.NewYearDesign;
    /** Whether the countdown shows all season long. */
    initialChip: boolean;
}) {
    const t = useTranslations("admin");
    const [saved, setSaved] = useState(initial);
    const [draft, setDraft] = useState(initial);
    const [error, setError] = useState("");
    const [saving, startSaving] = useTransition();
    const [year, setYear] = useState(() => String(new Date().getFullYear() + 1));
    // Seconds left in the preview: 0 is the greeting, null is not previewing.
    const [left, setLeft] = useState<number | null>(null);
    const stop = useCallback(() => setLeft(null), []);
    const [chip, setChip] = useState(initialChip);

    function changeChip(next: boolean) {
        setError("");
        setChip(next);
        startSaving(async () => {
            const result = await setNewYearChipAction(next).catch(() => ({
                error: t("settings.seasonal.notSaved")
            }));
            if (!result.error) return;
            setError(result.error);
            setChip(!next);
        });
    }

    useEffect(() => {
        if (!left) return;
        const timer = window.setTimeout(() => setLeft(left - 1), 1000);
        return () => window.clearTimeout(timer);
    }, [left]);

    const parsed = core.newYearDesignSchema.safeParse(draft);
    const issueOf = (field: keyof core.NewYearDesign) => {
        const code = parsed.success
            ? undefined
            : parsed.error.issues.find((issue) => issue.path[0] === field)?.message;
        if (code === "tooDark") return t("settings.seasonal.newYear.tooDark");
        if (code === "tooLong")
            return t("settings.seasonal.newYear.tooLong", { max: core.NEW_YEAR_MESSAGE_MAX });
        return code ? t("settings.seasonal.newYear.notAColor") : null;
    };
    // What is drawn while a color is half typed: the last one that was whole.
    const shown = parsed.success ? parsed.data : saved;
    const validYear = /^[1-9]\d{3}$/.test(year);
    const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

    function save(next: core.NewYearDesign) {
        setError("");
        setDraft(next);
        startSaving(async () => {
            const result = await saveNewYearDesignAction(next).catch(() => ({
                error: t("settings.seasonal.notSaved")
            }));
            if (result.error) setError(result.error);
            else setSaved(next);
        });
    }

    const color = (field: "primary" | "secondary") => {
        const issue = issueOf(field);
        const label = t(`settings.seasonal.newYear.${field}`);
        return (
            <div className="flex min-w-0 flex-col gap-1">
                <span className={settingType.hint}>{label}</span>
                <ColorField
                    value={/^#[0-9a-f]{6}$/i.test(draft[field]) ? draft[field] : shown[field]}
                    onChange={(hex) => setDraft({ ...draft, [field]: hex })}
                    label={label}
                    invalid={!!issue}
                    className="w-40"
                />
                {issue ? <p className={settingType.error}>{issue}</p> : null}
            </div>
        );
    };

    const messageIssue = issueOf("message");

    return (
        <Card className="mt-4">
            <CardHeader>
                <CardTitle>{t("settings.seasonal.newYear.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t("settings.seasonal.newYear.body")}
                </p>
                <label className="flex items-center justify-between gap-3">
                    <span className={cn(settingType.body, "min-w-0")}>
                        {t("settings.seasonal.newYear.countdownChip")}
                    </span>
                    <Switch
                        checked={chip}
                        onChange={changeChip}
                        aria-label={t("settings.seasonal.newYear.countdownChip")}
                    />
                </label>
                <div className="new-year-sky rounded-lg p-4">
                    <NewYearArt
                        value={validYear ? year : String(new Date().getFullYear() + 1)}
                        design={shown}
                        label={year}
                        className="h-24 w-full"
                    />
                </div>
                <div className="flex flex-wrap items-start gap-3">
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className={settingType.hint}>
                            {t("settings.seasonal.newYear.style")}
                        </span>
                        <Select
                            value={draft.style}
                            onValueChange={(style) =>
                                setDraft({ ...draft, style: style as core.NewYearStyle })
                            }
                            options={core.NEW_YEAR_STYLES.map((style) => ({
                                value: style,
                                label: t(`settings.seasonal.newYear.styles.${style}`)
                            }))}
                            aria-label={t("settings.seasonal.newYear.style")}
                            className="w-44"
                        />
                    </div>
                    {color("primary")}
                    {color("secondary")}
                </div>
                <label className="flex flex-col gap-1">
                    <span className={settingType.hint}>
                        {t("settings.seasonal.newYear.message")}
                    </span>
                    <Input
                        value={draft.message}
                        onChange={(event) => setDraft({ ...draft, message: event.target.value })}
                        aria-invalid={messageIssue ? true : undefined}
                    />
                    <span className={messageIssue ? settingType.error : settingType.hint}>
                        {messageIssue ??
                            t("settings.seasonal.newYear.messageHint", { example: "{year}" })}
                    </span>
                </label>
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                    <Button
                        size="sm"
                        onClick={() => parsed.success && save(parsed.data)}
                        disabled={!dirty || !parsed.success || saving}
                    >
                        {t("settings.seasonal.newYear.save")}
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => save(core.DEFAULT_NEW_YEAR_DESIGN)}
                        disabled={saving}
                    >
                        {t("settings.seasonal.newYear.reset")}
                    </Button>
                </div>
                <div className="flex flex-wrap items-end gap-2 border-t border-border pt-4">
                    <label className="flex flex-col gap-1">
                        <span className={settingType.hint}>
                            {t("settings.seasonal.newYear.previewYear")}
                        </span>
                        <Input
                            value={year}
                            onChange={(event) => setYear(event.target.value.replace(/\D/g, ""))}
                            inputMode="numeric"
                            maxLength={4}
                            aria-invalid={validYear ? undefined : true}
                            className="w-24"
                        />
                    </label>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setLeft(PREVIEW_SECONDS)}
                        disabled={!validYear}
                    >
                        {t("settings.seasonal.newYear.previewCountdown")}
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setLeft(0)}
                        disabled={!validYear}
                    >
                        {t("settings.seasonal.newYear.previewGreeting")}
                    </Button>
                </div>
            </CardBody>
            {left !== null ? (
                <NewYearOverlay
                    moment={
                        left > 0
                            ? { phase: "countdown", year: Number(year), remainingMs: left * 1000 }
                            : { phase: "greeting", year: Number(year) }
                    }
                    design={shown}
                    compact={false}
                    sound
                    ringBells
                    onDismiss={stop}
                />
            ) : null}
        </Card>
    );
}

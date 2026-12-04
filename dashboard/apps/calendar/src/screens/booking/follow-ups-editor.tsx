"use client";

/**
 * The emails a booking page sends after a meeting: each some hours after it
 * ends, with a subject and a body the booking's details are filled into.
 */

import { useCalendarT } from "../i18n";
import { Plus, Trash2 } from "lucide-react";
import { FieldRow, GroupHeading } from "../ui";
import { Button, Input, Textarea } from "@polaris/ui";
import { TEMPLATE_FIELDS } from "../../lib/booking-links";
import { MAX_FOLLOW_UPS, type FollowUp } from "../../lib/scheduling-schemas";

function newId(): string {
    return Array.from(
        { length: 8 },
        () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]
    ).join("");
}

export function FollowUpsEditor({
    value,
    onChange,
    error
}: {
    value: readonly FollowUp[];
    onChange: (followUps: FollowUp[]) => void;
    error: string | null;
}) {
    const t = useCalendarT();
    const update = (index: number, patch: Partial<FollowUp>) =>
        onChange(value.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)));
    const fields = TEMPLATE_FIELDS.map((field) => `{{${field}}}`).join("  ");

    return (
        <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
            <GroupHeading>{t("bookingPage.sectionFollowUps")}</GroupHeading>
            <p className="text-xs text-foreground-subtle">{t("bookingPage.followUpsHint")}</p>
            {value.map((entry, index) => (
                <div
                    key={entry.id}
                    className="flex flex-col gap-3 rounded-md border border-border p-3"
                >
                    <div className="flex flex-wrap items-end justify-between gap-2">
                        <FieldRow
                            label={t("bookingPage.followUpAfter")}
                            htmlFor={`bp-fu-after-${entry.id}`}
                        >
                            <Input
                                id={`bp-fu-after-${entry.id}`}
                                type="number"
                                inputMode="decimal"
                                min={0}
                                max={720}
                                step={0.5}
                                value={Math.round((entry.afterMinutes / 60) * 100) / 100}
                                onChange={(event) => {
                                    const hours = Number.parseFloat(event.target.value);
                                    update(index, {
                                        afterMinutes: Number.isNaN(hours)
                                            ? 0
                                            : Math.min(60 * 24 * 30, Math.max(0, Math.round(hours * 60)))
                                    });
                                }}
                                className="w-32"
                            />
                        </FieldRow>
                        <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            onClick={() => onChange(value.filter((_, at) => at !== index))}
                            aria-label={t("bookingPage.removeFollowUp")}
                            title={t("bookingPage.removeFollowUp")}
                        >
                            <Trash2 />
                        </Button>
                    </div>
                    <FieldRow label={`${t("bookingPage.followUpSubject")} *`} htmlFor={`bp-fu-subject-${entry.id}`}>
                        <Input
                            id={`bp-fu-subject-${entry.id}`}
                            value={entry.subject}
                            onChange={(event) => update(index, { subject: event.target.value })}
                            maxLength={200}
                            aria-required
                        />
                    </FieldRow>
                    <FieldRow label={`${t("bookingPage.followUpBody")} *`} htmlFor={`bp-fu-body-${entry.id}`}>
                        <Textarea
                            id={`bp-fu-body-${entry.id}`}
                            value={entry.body}
                            onChange={(event) => update(index, { body: event.target.value })}
                            rows={4}
                            maxLength={4000}
                            aria-required
                        />
                    </FieldRow>
                </div>
            ))}
            {error ? <span className="text-xs text-danger">{error}</span> : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words text-xs text-foreground-subtle">
                    {t("bookingPage.followUpFields", { fields })}
                </span>
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={value.length >= MAX_FOLLOW_UPS}
                    onClick={() =>
                        onChange([
                            ...value,
                            {
                                id: newId(),
                                afterMinutes: 60,
                                subject: t("bookingPage.followUpDefaultSubject", { name: "{{invitee_name}}" }),
                                body: t("bookingPage.followUpDefaultBody", {
                                    event: "{{event_name}}",
                                    date: "{{event_date}}"
                                })
                            }
                        ])
                    }
                >
                    <Plus />
                    {t("bookingPage.addFollowUp")}
                </Button>
            </div>
        </section>
    );
}

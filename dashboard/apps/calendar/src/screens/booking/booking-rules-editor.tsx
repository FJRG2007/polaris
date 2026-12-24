"use client";

/**
 * The booking page rules beyond weekly hours, as sections of the page editor:
 * approval and seats, when the page is open (a date range, closed days), how
 * many it takes (per week, per month, per person), what a visitor may change
 * afterwards, what they see once booked, the reminders, and an access code.
 */

import { Plus, X } from "lucide-react";
import { useCalendarT } from "../i18n";
import { FieldRow, GroupHeading } from "../ui";
import { useState, type ReactNode } from "react";
import { Button, Checkbox, DateInput, Input, Select, Switch, Textarea } from "@polaris/ui";
import {
    BOOKER_PERIODS,
    DATE_RANGE_KINDS,
    MAX_EXTRA_DURATIONS,
    MAX_GUESTS,
    REMINDER_CHOICES,
    type BookingRules
} from "../../lib/scheduling-schemas";

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
            <GroupHeading>{title}</GroupHeading>
            {children}
        </section>
    );
}

function Toggle({
    label,
    hint,
    checked,
    onChange
}: {
    label: string;
    hint: string;
    checked: boolean;
    onChange: (value: boolean) => void;
}) {
    return (
        <label className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 flex-col">
                <span>{label}</span>
                <span className="text-xs text-foreground-subtle">{hint}</span>
            </span>
            <Switch checked={checked} onChange={onChange} aria-label={label} />
        </label>
    );
}

/** A whole number or nothing: an empty field is "no limit". */
function OptionalNumber({
    id,
    value,
    onChange,
    min,
    max,
    placeholder
}: {
    id: string;
    value: number | null;
    onChange: (value: number | null) => void;
    min: number;
    max: number;
    placeholder?: string;
}) {
    return (
        <Input
            id={id}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            value={value ?? ""}
            placeholder={placeholder}
            onChange={(event) => {
                const raw = event.target.value.trim();
                const parsed = Number.parseInt(raw, 10);
                onChange(raw === "" || Number.isNaN(parsed) ? null : parsed);
            }}
        />
    );
}

export function BookingRulesEditor({
    rules,
    onChange,
    error,
    hasAccessCode,
    accessCode,
    clearCode,
    onAccessCode,
    onClearCode,
    accessCodeError
}: {
    rules: BookingRules;
    onChange: (rules: BookingRules) => void;
    error: string | null;
    hasAccessCode: boolean;
    accessCode: string;
    clearCode: boolean;
    onAccessCode: (code: string) => void;
    onClearCode: (clear: boolean) => void;
    accessCodeError: string | null;
}) {
    const t = useCalendarT();
    const [closedFrom, setClosedFrom] = useState("");
    const [closedTo, setClosedTo] = useState("");
    const [extraLength, setExtraLength] = useState("");
    const set = <K extends keyof BookingRules>(key: K, value: BookingRules[K]) =>
        onChange({ ...rules, [key]: value });
    const cutoffHours = Math.round((rules.changeCutoffMinutes / 60) * 100) / 100;
    const reminderLabel = (minutes: number) =>
        minutes % 1440 === 0
            ? t("bookingPage.reminderDays", { n: minutes / 1440 })
            : minutes % 60 === 0
              ? t("bookingPage.reminderHours", { n: minutes / 60 })
              : t("bookingPage.reminderMinutes", { n: minutes });

    return (
        <>
            <Section title={t("bookingPage.sectionApproval")}>
                <Toggle
                    label={t("bookingPage.requiresApproval")}
                    hint={t("bookingPage.requiresApprovalHint")}
                    checked={rules.requiresApproval}
                    onChange={(value) => set("requiresApproval", value)}
                />
                <FieldRow label={t("bookingPage.seats")} htmlFor="bp-seats">
                    <Input
                        id="bp-seats"
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={500}
                        value={rules.seats}
                        onChange={(event) =>
                            set("seats", Math.max(1, Number.parseInt(event.target.value, 10) || 1))
                        }
                        className="w-32"
                    />
                </FieldRow>
                <p className="text-xs text-foreground-subtle">{t("bookingPage.seatsHint")}</p>
                {rules.seats > 1 ? (
                    <Toggle
                        label={t("bookingPage.showSeatsLeft")}
                        hint={t("bookingPage.showSeatsLeftHint")}
                        checked={rules.showSeatsLeft}
                        onChange={(value) => set("showSeatsLeft", value)}
                    />
                ) : null}
            </Section>

            <Section title={t("bookingPage.sectionInvitee")}>
                <div className="flex flex-col gap-2">
                    <span className="text-sm">{t("bookingPage.extraLengths")}</span>
                    <span className="text-xs text-foreground-subtle">
                        {rules.seats > 1
                            ? t("bookingPage.extraLengthsSeats")
                            : t("bookingPage.extraLengthsHint")}
                    </span>
                    {rules.durationOptions.length > 0 ? (
                        <ul className="flex flex-wrap gap-2">
                            {rules.durationOptions.map((minutes) => (
                                <li
                                    key={minutes}
                                    className="flex items-center gap-1 rounded-md border border-border px-2 py-0.5"
                                >
                                    <span className="tabular-nums">
                                        {t("bookingPage.minutes", { n: minutes })}
                                    </span>
                                    <Button
                                        size="icon-sm"
                                        variant="ghost"
                                        onClick={() =>
                                            set(
                                                "durationOptions",
                                                rules.durationOptions.filter((entry) => entry !== minutes)
                                            )
                                        }
                                        aria-label={t("bookingPage.removeLength")}
                                        title={t("bookingPage.removeLength")}
                                    >
                                        <X />
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    <div className="flex flex-wrap items-end gap-2">
                        <FieldRow label={t("bookingPage.lengthMinutes")} htmlFor="bp-extra-length">
                            <Input
                                id="bp-extra-length"
                                type="number"
                                inputMode="numeric"
                                min={5}
                                max={720}
                                value={extraLength}
                                onChange={(event) => setExtraLength(event.target.value)}
                                className="w-32"
                            />
                        </FieldRow>
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={(() => {
                                const minutes = Number.parseInt(extraLength, 10);
                                return (
                                    rules.seats > 1 ||
                                    rules.durationOptions.length >= MAX_EXTRA_DURATIONS ||
                                    !(minutes >= 5 && minutes <= 720) ||
                                    rules.durationOptions.includes(minutes)
                                );
                            })()}
                            onClick={() => {
                                const minutes = Number.parseInt(extraLength, 10);
                                set(
                                    "durationOptions",
                                    [...rules.durationOptions, minutes].sort((a, b) => a - b)
                                );
                                setExtraLength("");
                            }}
                        >
                            <Plus />
                            {t("bookingPage.addLength")}
                        </Button>
                    </div>
                </div>
                <Toggle
                    label={t("bookingPage.allowGuests")}
                    hint={t("bookingPage.allowGuestsHint")}
                    checked={rules.guests.allowed}
                    onChange={(allowed) => set("guests", { ...rules.guests, allowed })}
                />
                {rules.guests.allowed ? (
                    <FieldRow label={t("bookingPage.maxGuests")} htmlFor="bp-guests">
                        <Input
                            id="bp-guests"
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={MAX_GUESTS}
                            value={rules.guests.max}
                            onChange={(event) =>
                                set("guests", {
                                    ...rules.guests,
                                    max: Math.min(
                                        MAX_GUESTS,
                                        Math.max(1, Number.parseInt(event.target.value, 10) || 1)
                                    )
                                })
                            }
                            className="w-32"
                        />
                    </FieldRow>
                ) : null}
                <Toggle
                    label={t("bookingPage.lockTimezone")}
                    hint={t("bookingPage.lockTimezoneHint")}
                    checked={rules.lockTimezone}
                    onChange={(value) => set("lockTimezone", value)}
                />
            </Section>

            <Section title={t("bookingPage.sectionDates")}>
                <FieldRow label={t("bookingPage.dateRange")} htmlFor="bp-range" error={error}>
                    <Select
                        id="bp-range"
                        value={rules.dateRange.kind}
                        onValueChange={(kind) =>
                            set("dateRange", {
                                ...rules.dateRange,
                                kind: kind as BookingRules["dateRange"]["kind"]
                            })
                        }
                        options={DATE_RANGE_KINDS.map((kind) => ({
                            value: kind,
                            label: t(`bookingPage.range.${kind}`)
                        }))}
                        aria-label={t("bookingPage.dateRange")}
                        className="w-full sm:w-72"
                    />
                </FieldRow>
                {rules.dateRange.kind === "range" ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <FieldRow label={t("bookingPage.rangeFrom")} htmlFor="bp-range-from">
                            <DateInput
                                id="bp-range-from"
                                value={rules.dateRange.from ?? ""}
                                onValueChange={(value) =>
                                    set("dateRange", { ...rules.dateRange, from: value || null })
                                }
                            />
                        </FieldRow>
                        <FieldRow label={t("bookingPage.rangeTo")} htmlFor="bp-range-to">
                            <DateInput
                                id="bp-range-to"
                                value={rules.dateRange.to ?? ""}
                                onValueChange={(value) =>
                                    set("dateRange", { ...rules.dateRange, to: value || null })
                                }
                            />
                        </FieldRow>
                    </div>
                ) : null}
                <div className="flex flex-col gap-2">
                    <span className="text-sm">{t("bookingPage.closedDays")}</span>
                    <span className="text-xs text-foreground-subtle">
                        {t("bookingPage.closedDaysHint")}
                    </span>
                    {rules.excluded.length > 0 ? (
                        <ul className="flex flex-col gap-1.5">
                            {rules.excluded.map((range, index) => (
                                <li
                                    key={`${range.from}-${range.to}-${index}`}
                                    className="flex min-w-0 items-center justify-between gap-2"
                                >
                                    <span className="min-w-0 truncate tabular-nums">
                                        {range.from === range.to
                                            ? range.from
                                            : `${range.from} - ${range.to}`}
                                    </span>
                                    <Button
                                        size="icon-sm"
                                        variant="ghost"
                                        onClick={() =>
                                            set(
                                                "excluded",
                                                rules.excluded.filter((_, at) => at !== index)
                                            )
                                        }
                                        aria-label={t("bookingPage.removeClosed")}
                                        title={t("bookingPage.removeClosed")}
                                    >
                                        <X />
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    <div className="flex flex-wrap items-end gap-2">
                        <FieldRow label={t("bookingPage.rangeFrom")} htmlFor="bp-closed-from">
                            <DateInput
                                id="bp-closed-from"
                                value={closedFrom}
                                onValueChange={setClosedFrom}
                            />
                        </FieldRow>
                        <FieldRow label={t("bookingPage.rangeTo")} htmlFor="bp-closed-to">
                            <DateInput id="bp-closed-to" value={closedTo} onValueChange={setClosedTo} />
                        </FieldRow>
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={!closedFrom || rules.excluded.length >= 60}
                            onClick={() => {
                                const to = closedTo && closedTo >= closedFrom ? closedTo : closedFrom;
                                set("excluded", [...rules.excluded, { from: closedFrom, to }]);
                                setClosedFrom("");
                                setClosedTo("");
                            }}
                        >
                            <Plus />
                            {t("bookingPage.addClosed")}
                        </Button>
                    </div>
                </div>
            </Section>

            <Section title={t("bookingPage.sectionLimits")}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <FieldRow label={t("bookingPage.maxPerWeek")} htmlFor="bp-week">
                        <OptionalNumber
                            id="bp-week"
                            value={rules.maxPerWeek}
                            min={1}
                            max={1000}
                            placeholder={t("bookingPage.noLimit")}
                            onChange={(value) => set("maxPerWeek", value)}
                        />
                    </FieldRow>
                    <FieldRow label={t("bookingPage.maxPerMonth")} htmlFor="bp-month">
                        <OptionalNumber
                            id="bp-month"
                            value={rules.maxPerMonth}
                            min={1}
                            max={1000}
                            placeholder={t("bookingPage.noLimit")}
                            onChange={(value) => set("maxPerMonth", value)}
                        />
                    </FieldRow>
                    <FieldRow label={t("bookingPage.perBooker")} htmlFor="bp-booker">
                        <OptionalNumber
                            id="bp-booker"
                            value={rules.bookerLimit.max}
                            min={1}
                            max={100}
                            placeholder={t("bookingPage.noLimit")}
                            onChange={(max) => set("bookerLimit", { ...rules.bookerLimit, max })}
                        />
                    </FieldRow>
                    <FieldRow label={t("bookingPage.perBookerPeriod")} htmlFor="bp-booker-period">
                        <Select
                            id="bp-booker-period"
                            value={rules.bookerLimit.period}
                            onValueChange={(period) =>
                                set("bookerLimit", {
                                    ...rules.bookerLimit,
                                    period: period as BookingRules["bookerLimit"]["period"]
                                })
                            }
                            options={BOOKER_PERIODS.map((period) => ({
                                value: period,
                                label: t(`bookingPage.period.${period}`)
                            }))}
                            aria-label={t("bookingPage.perBookerPeriod")}
                            className="w-full"
                        />
                    </FieldRow>
                </div>
                <p className="text-xs text-foreground-subtle">{t("bookingPage.perBookerHint")}</p>
            </Section>

            <Section title={t("bookingPage.sectionChanges")}>
                <Toggle
                    label={t("bookingPage.allowCancel")}
                    hint={t("bookingPage.allowCancelHint")}
                    checked={rules.allowCancel}
                    onChange={(value) => set("allowCancel", value)}
                />
                <Toggle
                    label={t("bookingPage.allowReschedule")}
                    hint={t("bookingPage.allowRescheduleHint")}
                    checked={rules.allowReschedule}
                    onChange={(value) => set("allowReschedule", value)}
                />
                <FieldRow label={t("bookingPage.changeCutoff")} htmlFor="bp-cutoff">
                    <Input
                        id="bp-cutoff"
                        type="number"
                        inputMode="decimal"
                        min={0}
                        max={720}
                        step={0.5}
                        value={cutoffHours}
                        onChange={(event) => {
                            const hours = Number.parseFloat(event.target.value);
                            set(
                                "changeCutoffMinutes",
                                Number.isNaN(hours)
                                    ? 0
                                    : Math.min(60 * 24 * 30, Math.max(0, Math.round(hours * 60)))
                            );
                        }}
                        className="w-32"
                    />
                </FieldRow>
                <p className="text-xs text-foreground-subtle">{t("bookingPage.changeCutoffHint")}</p>
            </Section>

            <Section title={t("bookingPage.sectionAfter")}>
                <FieldRow label={t("bookingPage.confirmationMessage")} htmlFor="bp-message">
                    <Textarea
                        id="bp-message"
                        value={rules.confirmationMessage}
                        onChange={(event) => set("confirmationMessage", event.target.value)}
                        rows={3}
                        maxLength={2000}
                    />
                </FieldRow>
                <FieldRow
                    label={t("bookingPage.redirectUrl")}
                    htmlFor="bp-redirect"
                    error={error}
                >
                    <Input
                        id="bp-redirect"
                        type="url"
                        inputMode="url"
                        value={rules.redirectUrl}
                        placeholder="https://"
                        onChange={(event) => set("redirectUrl", event.target.value)}
                        maxLength={2000}
                    />
                </FieldRow>
                <p className="text-xs text-foreground-subtle">{t("bookingPage.redirectHint")}</p>
                <Toggle
                    label={t("bookingPage.redirectPassDetails")}
                    hint={t("bookingPage.redirectPassDetailsHint")}
                    checked={rules.redirectPassDetails}
                    onChange={(value) => set("redirectPassDetails", value)}
                />
            </Section>

            <Section title={t("bookingPage.sectionReminders")}>
                <p className="text-xs text-foreground-subtle">{t("bookingPage.remindersHint")}</p>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                    {REMINDER_CHOICES.map((minutes) => {
                        const on = rules.reminders.includes(minutes);
                        return (
                            <label key={minutes} className="flex items-center gap-2">
                                <Checkbox
                                    checked={on}
                                    disabled={!on && rules.reminders.length >= 3}
                                    onChange={(event) =>
                                        set(
                                            "reminders",
                                            event.target.checked
                                                ? [...rules.reminders, minutes].sort((a, b) => b - a)
                                                : rules.reminders.filter((entry) => entry !== minutes)
                                        )
                                    }
                                />
                                {reminderLabel(minutes)}
                            </label>
                        );
                    })}
                </div>
                <Toggle
                    label={t("bookingPage.textReminders")}
                    hint={t("bookingPage.textRemindersHint")}
                    checked={rules.textReminders}
                    onChange={(value) => set("textReminders", value)}
                />
            </Section>

            <Section title={t("bookingPage.sectionAccess")}>
                <p className="text-xs text-foreground-subtle">
                    {hasAccessCode && !clearCode
                        ? t("bookingPage.accessCodeSet")
                        : t("bookingPage.accessCodeHint")}
                </p>
                <FieldRow
                    label={hasAccessCode ? t("bookingPage.accessCodeNew") : t("bookingPage.accessCode")}
                    htmlFor="bp-code"
                    error={accessCodeError}
                >
                    <Input
                        id="bp-code"
                        // A code the host shares with the people they invite, shown as
                        // typed: not an account password, so no breach or identity check.
                        // enigma:allow-no-breach-check enigma:allow-identity-password
                        type="text"
                        autoComplete="off"
                        spellCheck={false}
                        value={accessCode}
                        onChange={(event) => onAccessCode(event.target.value)}
                        maxLength={64}
                    />
                </FieldRow>
                {hasAccessCode ? (
                    <label className="flex items-center gap-2">
                        <Checkbox
                            checked={clearCode}
                            onChange={(event) => onClearCode(event.target.checked)}
                        />
                        {t("bookingPage.accessCodeRemove")}
                    </label>
                ) : null}
            </Section>
        </>
    );
}

"use client";

/**
 * What a device may reach, when, and how fast: the one form behind both a single
 * device's Access section and a policy. It holds no state of its own and sends
 * nothing; the parent owns the draft, checks it (`restriction-draft.ts`) and decides
 * what pressing Apply means.
 */

import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DAYS, type Day } from "@/lib/router/equipment/clients/shapes";
import { limitOf, mbps, restrictionOf, type Draft, type Scope } from "./restriction-draft";

const SCOPES: readonly Scope[] = ["none", "internet", "destinations", "everything"];

export function RestrictionFields({
    id,
    draft,
    onChange,
    disabled = false,
    limitTitle,
    limitHint
}: {
    /** Prefix for the controls' ids, so two forms on a screen never share one. */
    id: string;
    draft: Draft;
    onChange: (next: Draft) => void;
    disabled?: boolean;
    /** What the cap applies to, said by the parent: one device, or each of a policy's. */
    limitTitle: string;
    limitHint: string;
}) {
    const t = useTranslations("router");
    const restriction = restrictionOf(draft);
    const limit = limitOf(draft);
    const restrictionError = !restriction.ok && restriction.error ? restriction.error : null;
    const limitError = !limit.ok && limit.error ? limit.error : null;
    const toggleDay = (day: Day) =>
        onChange({
            ...draft,
            days: draft.days.includes(day)
                ? draft.days.filter((one) => one !== day)
                : [...draft.days, day]
        });

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <Field id={`${id}-scope`} label={t("devices.access.scope")}>
                <ui.Select
                    id={`${id}-scope`}
                    aria-label={t("devices.access.scope")}
                    value={draft.scope}
                    disabled={disabled}
                    onValueChange={(scope) => onChange({ ...draft, scope: scope as Scope })}
                    options={SCOPES.map((one) => ({
                        value: one,
                        label: t(`devices.access.scopes.${one}`)
                    }))}
                />
            </Field>
            {draft.scope !== "none" ? (
                <p className="min-w-0 text-xs text-muted-foreground">
                    {t(`devices.access.scopeHints.${draft.scope}`)}
                </p>
            ) : null}
            {draft.scope === "destinations" ? (
                <Field
                    id={`${id}-destinations`}
                    label={t("devices.access.destinations")}
                    hint={t("devices.access.destinationsHint")}
                    error={
                        restrictionError === "badDestination" ||
                        restrictionError === "tooManyDestinations"
                            ? t(`devices.access.errors.${restrictionError}`)
                            : null
                    }
                >
                    <ui.Textarea
                        id={`${id}-destinations`}
                        value={draft.destinations}
                        rows={3}
                        disabled={disabled}
                        spellCheck={false}
                        className="font-mono text-xs"
                        placeholder="203.0.113.7"
                        onChange={(event) =>
                            onChange({ ...draft, destinations: event.target.value })
                        }
                    />
                </Field>
            ) : null}
            {draft.scope !== "none" ? (
                <div className="flex min-w-0 flex-col gap-2">
                    <label className="flex min-w-0 items-center gap-2 text-sm">
                        <ui.Checkbox
                            checked={draft.scheduled}
                            disabled={disabled}
                            onChange={(event) =>
                                onChange({ ...draft, scheduled: event.target.checked })
                            }
                        />
                        {t("devices.access.scheduled")}
                    </label>
                    {draft.scheduled ? (
                        <div className="flex min-w-0 flex-col gap-2 ps-6">
                            <div
                                className="flex min-w-0 flex-wrap gap-1.5"
                                role="group"
                                aria-label={t("devices.access.days")}
                            >
                                {DAYS.map((day) => (
                                    <ui.Button
                                        key={day}
                                        type="button"
                                        size="sm"
                                        variant={draft.days.includes(day) ? "primary" : "outline"}
                                        aria-pressed={draft.days.includes(day)}
                                        disabled={disabled}
                                        onClick={() => toggleDay(day)}
                                    >
                                        {t(`devices.access.dayNames.${day}`)}
                                    </ui.Button>
                                ))}
                            </div>
                            <div className="flex min-w-0 flex-wrap items-start gap-2">
                                <Field id={`${id}-from`} label={t("devices.access.from")}>
                                    <ui.Input
                                        id={`${id}-from`}
                                        type="time"
                                        className="w-32"
                                        value={draft.from}
                                        disabled={disabled}
                                        onChange={(event) =>
                                            onChange({ ...draft, from: event.target.value })
                                        }
                                    />
                                </Field>
                                <Field id={`${id}-to`} label={t("devices.access.to")}>
                                    <ui.Input
                                        id={`${id}-to`}
                                        type="time"
                                        className="w-32"
                                        value={draft.to}
                                        disabled={disabled}
                                        onChange={(event) =>
                                            onChange({ ...draft, to: event.target.value })
                                        }
                                    />
                                </Field>
                            </div>
                            {restrictionError === "badDays" || restrictionError === "badTime" ? (
                                <p role="alert" className="text-xs text-danger">
                                    {t(`devices.access.errors.${restrictionError}`)}
                                </p>
                            ) : (
                                <p className="text-xs text-muted-foreground">
                                    {t("devices.access.scheduleHint")}
                                </p>
                            )}
                        </div>
                    ) : null}
                </div>
            ) : null}
            <div className="flex min-w-0 flex-col gap-2">
                <p className="text-sm font-medium">{limitTitle}</p>
                <div className="flex min-w-0 flex-wrap items-start gap-2">
                    <Field
                        id={`${id}-down`}
                        label={t("devices.actions.down")}
                        error={
                            limitError && draft.down.trim() !== "" && mbps(draft.down) === null
                                ? t("devices.actions.badLimit")
                                : null
                        }
                    >
                        <ui.Input
                            id={`${id}-down`}
                            className="w-32"
                            inputMode="numeric"
                            maxLength={5}
                            value={draft.down}
                            disabled={disabled}
                            onChange={(event) => onChange({ ...draft, down: event.target.value })}
                        />
                    </Field>
                    <Field
                        id={`${id}-up`}
                        label={t("devices.actions.up")}
                        error={
                            limitError && draft.up.trim() !== "" && mbps(draft.up) === null
                                ? t("devices.actions.badLimit")
                                : null
                        }
                    >
                        <ui.Input
                            id={`${id}-up`}
                            className="w-32"
                            inputMode="numeric"
                            maxLength={5}
                            value={draft.up}
                            disabled={disabled}
                            onChange={(event) => onChange({ ...draft, up: event.target.value })}
                        />
                    </Field>
                </div>
                <p className="text-xs text-muted-foreground">{limitHint}</p>
            </div>
        </div>
    );
}

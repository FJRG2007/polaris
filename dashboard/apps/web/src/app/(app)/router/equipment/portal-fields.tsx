"use client";

/** The captive portal setting of a network, inside the network dialog. Off by default. */

import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    DEFAULT_PORTAL,
    MAX_TERMS,
    PORTAL_MODES,
    RETENTION_DAYS,
    type PortalConfig,
    type PortalMode
} from "@/lib/router/portal/schema";

/** Session lengths offered, in minutes. */
const SESSIONS = [60, 240, 720, 1440, 4320, 10080, 43200];

export function PortalFields({
    value,
    onChange,
    error
}: {
    value: PortalConfig | null;
    onChange: (next: PortalConfig | null) => void;
    /** Problems the shared schema found, by field path under `portal`, already translated. */
    error: (field: string) => string | null;
}) {
    const t = useTranslations("router");
    const sessions = value && !SESSIONS.includes(value.sessionMinutes)
        ? [...SESSIONS, value.sessionMinutes].sort((a, b) => a - b)
        : SESSIONS;
    return (
        <>
            <label className="flex min-w-0 items-center gap-2 text-sm font-medium sm:col-span-2">
                <ui.Checkbox
                    checked={value !== null}
                    onChange={(event) => onChange(event.target.checked ? DEFAULT_PORTAL : null)}
                />
                {t("portal.on")}
            </label>
            {value ? (
                <>
                    <p className="text-xs text-muted-foreground sm:col-span-2">
                        {t("portal.onHint")}
                    </p>
                    <Field
                        id="net-portal-mode"
                        label={t("portal.mode")}
                        hint={t(`portal.modeHints.${value.mode}`)}
                    >
                        <ui.Select
                            id="net-portal-mode"
                            aria-label={t("portal.mode")}
                            value={value.mode}
                            onValueChange={(next) =>
                                onChange({
                                    ...value,
                                    mode: PORTAL_MODES.find((one) => one === next) ?? value.mode
                                })
                            }
                            options={PORTAL_MODES.map((mode: PortalMode) => ({
                                value: mode,
                                label: t(`portal.modes.${mode}`)
                            }))}
                        />
                    </Field>
                    {value.mode !== "voucher" ? (
                        <Field
                            id="net-portal-session"
                            label={t("portal.session")}
                            hint={t("portal.sessionHint")}
                        >
                            <ui.Select
                                id="net-portal-session"
                                aria-label={t("portal.session")}
                                value={String(value.sessionMinutes)}
                                onValueChange={(next) =>
                                    onChange({ ...value, sessionMinutes: Number(next) || value.sessionMinutes })
                                }
                                options={sessions.map((minutes) => ({
                                    value: String(minutes),
                                    label: t("portal.minutes", { minutes })
                                }))}
                            />
                        </Field>
                    ) : null}
                    <Field
                        id="net-portal-retention"
                        label={t("portal.retention")}
                        error={error("portal.retentionDays")}
                        hint={t("portal.retentionHint")}
                    >
                        <ui.Input
                            id="net-portal-retention"
                            inputMode="numeric"
                            value={String(value.retentionDays)}
                            onChange={(event) =>
                                onChange({
                                    ...value,
                                    retentionDays: Number(event.target.value.replace(/\D/g, "")) || 0
                                })
                            }
                            aria-describedby={undefined}
                            placeholder={String(RETENTION_DAYS.default)}
                        />
                    </Field>
                    <div className="sm:col-span-2">
                        <Field
                            id="net-portal-terms"
                            label={t("portal.terms")}
                            error={error("portal.terms")}
                            hint={t("portal.termsHint")}
                        >
                            <ui.Textarea
                                id="net-portal-terms"
                                rows={4}
                                maxLength={MAX_TERMS}
                                value={value.terms}
                                onChange={(event) => onChange({ ...value, terms: event.target.value })}
                            />
                        </Field>
                    </div>
                </>
            ) : null}
        </>
    );
}

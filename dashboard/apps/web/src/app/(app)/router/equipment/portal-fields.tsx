"use client";

/** The captive portal setting of a network, inside the network dialog. Off by default. */

import { useEffect, useState } from "react";
import * as ui from "@polaris/ui";
import { Ticket } from "lucide-react";
import { Field } from "../router-field";
import { DurationField } from "./duration-field";
import { NoLimitDialog } from "./no-limit-dialog";
import { signInAddressAction } from "./portal-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    DEFAULT_PORTAL,
    MAX_TERMS,
    PORTAL_ACCESS,
    PORTAL_MODES,
    RETENTION_DAYS,
    takesRegistration,
    takesVouchers,
    type PortalAccess,
    type PortalConfig,
    type PortalMode
} from "@/lib/router/portal/schema";

/** Session lengths offered, in minutes. */
const SESSIONS = [60, 240, 720, 1440, 4320, 10080, 43200];

export interface PortalCodes {
    /** The router already has this network's portal, so codes can be made. */
    readonly applied: boolean;
    readonly onOpen: () => void;
    /** Applies the network, which is what brings the portal to the router. */
    readonly onApply: () => void;
}

export function PortalFields({
    value,
    onChange,
    error,
    codes
}: {
    value: PortalConfig | null;
    onChange: (next: PortalConfig | null) => void;
    /** Problems the shared schema found, by field path under `portal`, already translated. */
    error: (field: string) => string | null;
    /** Where codes are made from; null where the network is not on a known router. */
    codes?: PortalCodes | null;
}) {
    const t = useTranslations("router");
    const [asking, setAsking] = useState(false);
    // Undefined while unknown, so nothing is claimed before the answer.
    const [signIn, setSignIn] = useState<string | null | undefined>(undefined);
    const accounts = value !== null && takesRegistration(value);
    useEffect(() => {
        if (!accounts) return;
        let live = true;
        void signInAddressAction()
            .then((answer) => {
                if (live && answer && "host" in answer) setSignIn(answer.host);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [accounts]);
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
                    {takesVouchers(value) && codes ? (
                        <div className="flex min-w-0 flex-col justify-end gap-1 pb-1">
                            {codes.applied ? (
                                <ui.Button type="button" variant="secondary" size="sm" onClick={codes.onOpen}>
                                    <Ticket aria-hidden />
                                    {t("portal.makeCodes")}
                                </ui.Button>
                            ) : (
                                <>
                                    <ui.Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        onClick={codes.onApply}
                                    >
                                        <Ticket aria-hidden />
                                        {t("portal.applyFirst")}
                                    </ui.Button>
                                    <p className="text-xs text-muted-foreground">
                                        {t("portal.applyFirstHint")}
                                    </p>
                                </>
                            )}
                        </div>
                    ) : null}
                    {takesRegistration(value) ? (
                        <>
                            <Field
                                id="net-portal-access"
                                label={t("portal.access")}
                                hint={t(`portal.accessHints.${value.access}`)}
                            >
                                <ui.Select
                                    id="net-portal-access"
                                    aria-label={t("portal.access")}
                                    value={value.access}
                                    onValueChange={(next) =>
                                        onChange({
                                            ...value,
                                            access:
                                                PORTAL_ACCESS.find((one) => one === next) ??
                                                value.access
                                        })
                                    }
                                    options={PORTAL_ACCESS.map((access: PortalAccess) => ({
                                        value: access,
                                        label: t(`portal.accesses.${access}`)
                                    }))}
                                />
                            </Field>
                            {signIn === undefined ? null : (
                                <p className="min-w-0 break-words text-xs text-muted-foreground sm:col-span-2">
                                    {signIn
                                        ? t("portal.signInAt", { host: signIn })
                                        : t("portal.signInOff")}
                                </p>
                            )}
                            <DurationField
                                id="net-portal-session"
                                label={t("portal.session")}
                                hint={
                                    value.sessionMinutes === null
                                        ? t("portal.sessionNoEnd")
                                        : t("portal.sessionHint")
                                }
                                error={error("portal.sessionMinutes")}
                                value={value.sessionMinutes}
                                presets={SESSIONS}
                                allowNone
                                onChange={(next) => {
                                    // No end is a choice that is warned about before it is made.
                                    if (next === null) setAsking(true);
                                    else onChange({ ...value, sessionMinutes: next });
                                }}
                            />
                        </>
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
                    <NoLimitDialog
                        open={asking}
                        onCancel={() => setAsking(false)}
                        onAccept={() => {
                            setAsking(false);
                            onChange({ ...value, sessionMinutes: null });
                        }}
                    />
                </>
            ) : null}
        </>
    );
}

"use client";

/**
 * Settings > Payments: whether the venue uses a customer screen beside the
 * till, and what it shows. Off, the role is not offered when linking a device
 * and paying never puts anything on one. Every change saves at once
 * (optimistic, put back with the reason if the server refuses).
 */

import { HINT, TOUCH_ROW } from "./touch";
import { unwrap, useHospitalityT } from "./i18n";
import { ListSkeleton } from "./skeleton-shapes";
import { Switch, cn, useToast } from "@polaris/ui";
import { useCallback, useEffect, useState } from "react";
import { CUSTOMER_SCREEN_PARTS, type CustomerScreen } from "../model/customer-screen";
import { readCashSettingsAction, saveCustomerScreenAction } from "../actions/cash-settings";

export function CustomerScreenPanel({ venueId }: { venueId: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [screen, setScreen] = useState<CustomerScreen | null>(null);
    const load = useCallback(() => {
        unwrap(() => readCashSettingsAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => setScreen(answer.customerScreen))
            .catch((caught: Error) => toast.show({ title: t("errors.loadFailed"), body: caught.message }));
    }, [venueId, t, toast]);
    useEffect(load, [load]);

    const save = (patch: Partial<CustomerScreen>) => {
        if (!screen) return;
        const before = screen;
        const next = { ...screen, ...patch };
        setScreen(next);
        unwrap(() => saveCustomerScreenAction({ venueId, customerScreen: next }), t("errors.saveFailed")).catch((caught: Error) => {
            setScreen(before);
            toast.show({ title: t("errors.saveFailed"), body: caught.message });
        });
    };

    if (!screen) return <ListSkeleton count={2} />;
    return (
        <fieldset className="flex min-w-0 flex-col gap-4 border-t border-border pt-4">
            <legend className="mb-1 text-sm font-semibold">{t("customerScreen.title")}</legend>
            <p className={HINT}>{t("customerScreen.hint")}</p>
            <label className={cn("flex min-w-0 items-center gap-2 text-sm", TOUCH_ROW)}>
                <Switch checked={screen.enabled} onChange={(on) => save({ enabled: on })} aria-label={t("customerScreen.enabled")} />
                <span>{t("customerScreen.enabled")}</span>
            </label>
            {screen.enabled ? (
                <div className="flex min-w-0 flex-col gap-2">
                    <span className="text-sm font-medium">{t("customerScreen.shows")}</span>
                    {CUSTOMER_SCREEN_PARTS.map((part) => (
                        <label key={part} className={cn("flex min-w-0 items-center gap-2 text-sm", TOUCH_ROW)}>
                            <Switch
                                checked={screen[part]}
                                disabled={part === "receiptQr" && !screen.thanks}
                                onChange={(on) => save({ [part]: on })}
                                aria-label={t(`customerScreen.parts.${part}`)}
                            />
                            <span>{t(`customerScreen.parts.${part}`)}</span>
                        </label>
                    ))}
                </div>
            ) : null}
        </fieldset>
    );
}

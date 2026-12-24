"use client";

/**
 * The till's half of the customer screen: while the pay dialog is open, what it
 * is charging goes to the screen numbered on this till, and leaves it when the
 * dialog closes. Best effort - a screen that cannot be reached never gets in
 * the way of taking the payment.
 */

import { TOUCH } from "./touch";
import { Select } from "@polaris/ui";
import { useEffect, useState } from "react";
import { useHospitalityT } from "./i18n";
import { DISPLAY_SCREENS, readScreen } from "../model/display";
import { clearDisplayAction, showOnDisplayAction } from "../actions/display";

const SCREEN_KEY = "hospitality:display-screen";
const OFF = "off";

function ignore(): void {
    // The customer screen is a courtesy; the till carries on without it.
}

/** The screen this till shows on (null: none), and the switch to change it. */
export function useCustomerScreen(venueId: string, orderId: string, amount: number, enabled = true): [number | null, (screen: number | null) => void] {
    const [screen, setScreen] = useState<number | null>(null);
    useEffect(() => {
        try {
            setScreen(readScreen(localStorage.getItem(SCREEN_KEY)));
        } catch {
            setScreen(readScreen(null));
        }
    }, []);
    // A split or a tip moves the amount on every tap: send the one it settles on.
    useEffect(() => {
        if (screen === null || !enabled) return;
        const timer = setTimeout(() => void showOnDisplayAction({ venueId, screen, orderId, amount }).catch(ignore), 300);
        return () => clearTimeout(timer);
    }, [venueId, screen, orderId, amount, enabled]);
    useEffect(() => {
        if (screen === null || !enabled) return;
        return () => void clearDisplayAction({ venueId, screen, orderId }).catch(ignore);
    }, [venueId, screen, orderId, enabled]);
    const choose = (next: number | null) => {
        setScreen(next);
        try {
            localStorage.setItem(SCREEN_KEY, next === null ? OFF : String(next));
        } catch {
            // Not remembered on this device; it still applies to this payment.
        }
    };
    return [screen, choose];
}

export function CustomerScreenPicker(props: { screen: number | null; onChange: (screen: number | null) => void }) {
    const t = useHospitalityT();
    return (
        <label className="flex min-w-0 items-center justify-between gap-2 text-sm">
            <span className="min-w-0 truncate text-muted-foreground">{t("display.tillScreen")}</span>
            <Select
                className={`${TOUCH} w-36 shrink-0`}
                value={props.screen === null ? OFF : String(props.screen)}
                onValueChange={(value) => props.onChange(value === OFF ? null : Number(value))}
                options={[{ value: OFF, label: t("display.tillOff") }, ...DISPLAY_SCREENS.map((n) => ({ value: String(n), label: t("display.screen", { no: n }) }))]}
            />
        </label>
    );
}

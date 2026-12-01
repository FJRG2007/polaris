"use client";

/**
 * A staff PIN typed on a shared screen: the field (digits only, hidden) and a
 * big keypad for a wet or gloved hand. Who is serving (`staff-gate`) and the
 * time clock (`clock-screen`) ask for it the same way.
 *
 * enigma:allow-no-breach-check - a 4-8 digit staff PIN, not an account
 * password; the server throttles wrong guesses (lib/staff.ts).
 */

import { TOUCH_TALL } from "./touch";
import type { ReactNode } from "react";
import { Delete } from "lucide-react";
import { Button, Input } from "@polaris/ui";
import { useHospitalityT } from "./i18n";

/** Whether a typed PIN has the shape the server accepts. */
export function pinReady(pin: string): boolean {
    return /^\d{4,8}$/.test(pin);
}

export function PinPad(props: {
    pin: string;
    onPin: (pin: string) => void;
    error: string | null;
    /** The id the error is drawn with, unique on the page. */
    errorId: string;
    onSubmit?: () => void;
    /** The keypad's corner key: Enter, or nothing when the screen has its own buttons. */
    submit?: ReactNode;
    autoFocus?: boolean;
}) {
    const t = useHospitalityT();
    const press = (digit: string) => props.onPin(props.pin.length < 8 ? props.pin + digit : props.pin);
    return (
        <form
            className="flex w-full max-w-xs flex-col gap-3"
            onSubmit={(event) => {
                event.preventDefault();
                props.onSubmit?.();
            }}
        >
            <Input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                value={props.pin}
                autoFocus={props.autoFocus}
                aria-label={t("staff.pin")}
                aria-invalid={props.error !== null || undefined}
                aria-describedby={props.error ? props.errorId : undefined}
                className={`h-9 text-center text-2xl tracking-[0.5em] ${TOUCH_TALL}`}
                onChange={(e) => props.onPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
            />
            {props.error ? (
                <p id={props.errorId} role="alert" className="text-sm text-destructive">{props.error}</p>
            ) : null}
            <div className="grid grid-cols-3 gap-2">
                {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
                    <Button key={d} type="button" variant="outline" size="lg" className={`text-xl ${TOUCH_TALL}`} onClick={() => press(d)}>
                        {d}
                    </Button>
                ))}
                <Button type="button" variant="ghost" size="lg" className={TOUCH_TALL} aria-label={t("staff.erase")} onClick={() => props.onPin(props.pin.slice(0, -1))}>
                    <Delete aria-hidden />
                </Button>
                <Button type="button" variant="outline" size="lg" className={`text-xl ${TOUCH_TALL}`} onClick={() => press("0")}>
                    0
                </Button>
                {props.submit ?? <span aria-hidden />}
            </div>
        </form>
    );
}

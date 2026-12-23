"use client";

/**
 * On and off, as one switch where the device is now - and the one sentence that
 * says why a control cannot be used.
 *
 * Its own file because two sets of controls draw it: the switch, socket and
 * light rows, and an air conditioner's, whose power is the same switch with a
 * mode and a temperature beside it.
 */

import { Power } from "lucide-react";
import { Switch, cn } from "@polaris/ui";
import { createContext, useContext, useId, type ReactNode } from "react";
import { usePlacesT } from "../use-places-t";
import type { PlacesTranslator } from "../../lib/i18n";
import type { DeviceAction, DeviceView } from "../../lib/device-kinds";

/** Why a device's controls cannot be used now, or an empty string when they can.
 *  Said rather than only grayed out: a control that is merely unavailable reads
 *  as broken. */
export function controlReason(
    device: DeviceView,
    canControl: boolean,
    t: PlacesTranslator
): string {
    if (!canControl) return t("devicePanel.noControl");
    if (!device.controllable) return t("devicePanel.watchOnly");
    if (!device.online) return t("devicePanel.offline");
    return "";
}

/** Set where a card already draws the power button, so the kind's own controls
 *  beside it do not draw a second switch for the same thing. */
export const SwitchShownElsewhere = createContext(false);

/**
 * A control that says why it cannot be used: on hover, and to a screen reader
 * through the id the control names in its `aria-describedby`.
 */
export function WithReason({
    reason,
    className,
    children
}: {
    /** Empty when the control can be used. */
    reason: string;
    className?: string;
    children: (describedBy: string | undefined) => ReactNode;
}) {
    const reasonId = useId();
    return (
        <span className={cn("inline-flex", className)} title={reason || undefined}>
            {children(reason ? reasonId : undefined)}
            {reason && (
                <span id={reasonId} className="sr-only">
                    {reason}
                </span>
            )}
        </span>
    );
}

/**
 * The large round power button of a card. It is a switch to a screen reader:
 * one control, pressed to flip, saying where it is.
 */
export function PowerButton({
    on,
    reason,
    label,
    onChange,
    className
}: {
    on: boolean;
    /** Why it cannot be pressed, or an empty string. */
    reason: string;
    label: string;
    onChange: (on: boolean) => void;
    className?: string;
}) {
    return (
        <WithReason reason={reason} className={cn("shrink-0", className)}>
            {(describedBy) => (
                <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={label}
                    aria-describedby={describedBy}
                    disabled={reason !== ""}
                    onClick={() => onChange(!on)}
                    className={cn(
                        "inline-flex size-11 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                        on ? "bg-success text-success-foreground" : "bg-muted text-muted-foreground"
                    )}
                >
                    <Power className="size-5" aria-hidden="true" />
                </button>
            )}
        </WithReason>
    );
}

/**
 * It flips the moment it is pressed: the screen above moves the device to where
 * it was told before the answer arrives, and back if the answer is a refusal. So
 * this reads the device and nothing else - there is no second, local idea of the
 * state to fall out of step with the badge beside it.
 *
 * When it cannot be pressed it still shows where the device is, off limits, and
 * says why - on hover, and to a screen reader - rather than disappearing.
 */
export function DeviceSwitch({
    device,
    canControl,
    onAct,
    className,
    round = false
}: {
    device: DeviceView;
    canControl: boolean;
    /** Not a lock: the device act shows the press at once and puts it back on a
     *  refusal, and a later press wins, so the switch stays pressable. */
    busy: boolean;
    onAct: (action: DeviceAction) => void;
    className?: string;
    /** A card's power button rather than a sliding switch. */
    round?: boolean;
}) {
    const t = usePlacesT();
    const shownElsewhere = useContext(SwitchShownElsewhere);
    const reason = controlReason(device, canControl, t);
    const on = device.online && device.state === "on";
    const label = t("devicePanel.switchName", { name: device.name });
    if (round) {
        return (
            <PowerButton
                on={on}
                reason={reason}
                label={label}
                onChange={(next) => onAct(next ? "turn-on" : "turn-off")}
                className={className}
            />
        );
    }
    if (shownElsewhere) return null;
    return (
        <WithReason reason={reason} className={cn("items-center", className)}>
            {(describedBy) => (
                <Switch
                    checked={on}
                    disabled={reason !== ""}
                    onChange={(next) => onAct(next ? "turn-on" : "turn-off")}
                    aria-label={label}
                    aria-describedby={describedBy}
                />
            )}
        </WithReason>
    );
}

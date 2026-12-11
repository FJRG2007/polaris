"use client";

/**
 * This device's settings: layout (standard or basic), touch (automatic, on or
 * off) and, on a linked device, which address it runs on. All are this
 * device's, remembered, and change the screen at once. They live on a page of
 * their own: the venue settings' Device section, and a "Device" tab on a
 * linked device. No header strip carries them (BUG-0346).
 */

import { HINT } from "./touch";
import type { ReactNode } from "react";
import { useHospitalityT } from "./i18n";
import { SegmentedControl, cn, settingType } from "@polaris/ui";
import { useConnectionPref, useHospitalityMode, useTouchActive, useTouchPref, useViewPrefsOnRoot, type ConnectionPref, type HospitalityMode, type TouchPref } from "./view-prefs";

/** The choices with a line each; used in the popover and in the venue settings. `device` adds the address choice of a linked device. */
export function ViewPrefsFields(props: { className?: string; device?: boolean }) {
    const t = useHospitalityT();
    const [connection, setConnection] = useConnectionPref();
    const [mode, setMode] = useHospitalityMode();
    const [touch, setTouch] = useTouchPref();
    const active = useTouchActive();
    const handSized = active || mode === "basic";
    return (
        <div className={cn("flex min-w-0 flex-col gap-4", props.className)}>
            <div className="flex min-w-0 flex-col gap-1.5">
                <span className={cn(settingType.title, "font-medium")}>{t("view.mode")}</span>
                <SegmentedControl<HospitalityMode>
                    aria-label={t("view.mode")}
                    size={handSized ? "lg" : "md"}
                    className="w-full"
                    value={mode}
                    onValueChange={setMode}
                    options={[
                        { value: "standard", label: t("view.standard") },
                        { value: "basic", label: t("view.basic") }
                    ]}
                />
                <p className={HINT}>{mode === "basic" ? t("view.basicHint") : t("view.standardHint")}</p>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
                <span className={cn(settingType.title, "font-medium")}>{t("view.touch")}</span>
                <SegmentedControl<TouchPref>
                    aria-label={t("view.touch")}
                    size={handSized ? "lg" : "md"}
                    className="w-full"
                    value={touch}
                    onValueChange={setTouch}
                    options={[
                        { value: "auto", label: t("view.touchAuto") },
                        { value: "on", label: t("view.touchOn") },
                        { value: "off", label: t("view.touchOff") }
                    ]}
                />
                <p className={HINT}>{t("view.touchHint")}</p>
                <p className={cn(HINT, "text-foreground")} aria-live="polite">{active ? t("view.touchActive") : t("view.touchInactive")}</p>
            </div>
            {props.device ? (
                <div className="flex min-w-0 flex-col gap-1.5">
                    <span className={cn(settingType.title, "font-medium")}>{t("view.connection")}</span>
                    <SegmentedControl<ConnectionPref>
                        aria-label={t("view.connection")}
                        size={handSized ? "lg" : "md"}
                        className="w-full"
                        value={connection}
                        onValueChange={setConnection}
                        options={[
                            { value: "opened", label: t("view.connectionOpened") },
                            { value: "lan", label: t("view.connectionLan") }
                        ]}
                    />
                    <p className={HINT}>{t("view.connectionHint")}</p>
                </div>
            ) : null}
            <p className={HINT}>{t("view.saved")}</p>
        </div>
    );
}

/** Applies this device's settings to the page; the screen itself draws nothing. */
export function ViewPrefsRoot() {
    useViewPrefsOnRoot();
    return null;
}

/** A linked device's own settings page: what its role lets it do, then the view choices. */
export function DeviceSettingsPage(props: { extra?: ReactNode }) {
    const t = useHospitalityT();
    return (
        <div className="mx-auto flex w-full min-w-0 max-w-xl flex-col gap-4 p-4">
            <h2 className="text-sm font-semibold">{t("view.title")}</h2>
            {props.extra ? <div className="border-b border-border pb-4">{props.extra}</div> : null}
            <ViewPrefsFields device />
        </div>
    );
}

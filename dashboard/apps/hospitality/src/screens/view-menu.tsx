"use client";

/**
 * This device's settings: a "Device" button at the end of every hospitality
 * tab strip (dashboard and linked device), and the same choices in the venue
 * settings. Nobody changes them during service, so on a phone the button is
 * only its icon and no layout toggle sits in a screen's own toolbar. View: standard or basic. Touch: automatic,
 * on or off. On a linked device also which address it runs on. All are this
 * device's, remembered, and change the screen at once.
 */

import { HINT, TOUCH } from "./touch";
import { useHospitalityT } from "./i18n";
import { MonitorCog } from "lucide-react";
import { Button, Popover, PopoverContent, PopoverTrigger, SegmentedControl, cn, settingType } from "@polaris/ui";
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

/**
 * The screen's hint on a phone: the tab strip has no room beside the tabs
 * there, so it takes a thin line of its own under them. Not on the order
 * screen, where every line of height goes to the product list.
 */
export function PhoneHint(props: { hint?: string }) {
    if (!props.hint) return null;
    return (
        <p data-screen-hint-compact className="shrink-0 truncate border-b px-3 py-1 text-xs text-muted-foreground md:hidden [body:has([data-order-screen])_&]:hidden" title={props.hint}>
            {props.hint}
        </p>
    );
}

/** The tab strip's end: what to do on this screen, then the Device button. Applies the settings to the page. */
export function ViewMenu(props: { hint?: string; device?: boolean }) {
    const t = useHospitalityT();
    useViewPrefsOnRoot();
    return (
        <div className="ms-auto flex min-w-0 shrink-0 items-center gap-3 ps-2">
            {props.hint ? (
                <p data-screen-hint className="hidden min-w-0 max-w-80 truncate text-sm text-muted-foreground md:block" title={props.hint}>
                    {props.hint}
                </p>
            ) : null}
            <Popover>
                <PopoverTrigger asChild>
                    <Button className={cn("shrink-0", TOUCH)} variant="ghost" size="sm" aria-label={t("view.title")}>
                        <MonitorCog aria-hidden />
                        <span className="max-md:sr-only">{t("view.button")}</span>
                    </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)] p-4">
                    <p className="mb-3 text-sm font-semibold">{t("view.title")}</p>
                    <ViewPrefsFields device={props.device} />
                </PopoverContent>
            </Popover>
        </div>
    );
}

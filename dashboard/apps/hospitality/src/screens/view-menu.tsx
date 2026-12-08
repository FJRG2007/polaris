"use client";

/**
 * This device's settings: a "Device" button at the end of every hospitality
 * tab strip (dashboard and linked device), and the same choices in the venue
 * settings. Nobody changes them during service, so on a phone the button is
 * only its icon and no layout toggle sits in a screen's own toolbar. View: standard or basic. Touch: automatic,
 * on or off. On a linked device also which address it runs on. All are this
 * device's, remembered, and change the screen at once. The screen's tip
 * beside the button can be hidden from its own cross and comes back from the
 * same menu: once read it is only noise, and it read like a step still to do
 * (BUG-0346).
 */

import { HINT, TOUCH } from "./touch";
import type { ReactNode } from "react";
import { useHospitalityT } from "./i18n";
import { MonitorCog, X } from "lucide-react";
import { Button, Popover, PopoverContent, PopoverTrigger, SegmentedControl, cn, settingType } from "@polaris/ui";
import { useConnectionPref, useHintsPref, useHospitalityMode, useTouchActive, useTouchPref, useViewPrefsOnRoot, type ConnectionPref, type HintsPref, type HospitalityMode, type TouchPref } from "./view-prefs";

/** The choices with a line each; used in the popover and in the venue settings. `device` adds the address choice of a linked device. */
export function ViewPrefsFields(props: { className?: string; device?: boolean }) {
    const t = useHospitalityT();
    const [connection, setConnection] = useConnectionPref();
    const [mode, setMode] = useHospitalityMode();
    const [touch, setTouch] = useTouchPref();
    const [hints, setHints] = useHintsPref();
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
            <div className="flex min-w-0 flex-col gap-1.5">
                <span className={cn(settingType.title, "font-medium")}>{t("view.hints")}</span>
                <SegmentedControl<HintsPref>
                    aria-label={t("view.hints")}
                    size={handSized ? "lg" : "md"}
                    className="w-full"
                    value={hints}
                    onValueChange={setHints}
                    options={[
                        { value: "on", label: t("view.hintsOn") },
                        { value: "off", label: t("view.hintsOff") }
                    ]}
                />
                <p className={HINT}>{t("view.hintsHint")}</p>
            </div>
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
    const t = useHospitalityT();
    const [hints, setHints] = useHintsPref();
    if (!props.hint || hints === "off") return null;
    return (
        <div data-screen-hint-compact className="flex min-w-0 shrink-0 items-center gap-2 border-b ps-3 pe-1 md:hidden [body:has([data-order-screen])_&]:hidden">
            <p className="min-w-0 flex-1 truncate py-1 text-xs text-muted-foreground" title={props.hint}>
                {props.hint}
            </p>
            <Button className="size-7 shrink-0" variant="ghost" size="icon" aria-label={t("view.hideHint")} title={t("view.hideHint")} onClick={() => setHints("off")}>
                <X aria-hidden />
            </Button>
        </div>
    );
}

/**
 * The tab strip's end: what to do on this screen, then the Device button.
 * Applies the settings to the page even with `menu={false}`, where the screen
 * offers them itself.
 */
export function ViewMenu(props: { hint?: string; device?: boolean; menu?: boolean; extra?: ReactNode }) {
    const t = useHospitalityT();
    const [hints, setHints] = useHintsPref();
    useViewPrefsOnRoot();
    return (
        <div className="ms-auto flex min-w-0 shrink-0 items-center gap-3 ps-2">
            {props.hint && hints === "on" ? (
                <div data-screen-hint className="hidden min-w-0 max-w-80 items-center gap-1 md:flex">
                    <p className="min-w-0 truncate text-sm text-muted-foreground" title={props.hint}>
                        {props.hint}
                    </p>
                    <Button className="size-7 shrink-0" variant="ghost" size="icon" aria-label={t("view.hideHint")} title={t("view.hideHint")} onClick={() => setHints("off")}>
                        <X aria-hidden />
                    </Button>
                </div>
            ) : null}
            {props.menu === false ? null : (
                <Popover>
                    <PopoverTrigger asChild>
                        <Button className={cn("shrink-0", TOUCH)} variant="ghost" size="sm" aria-label={t("view.title")}>
                            <MonitorCog aria-hidden />
                            <span className="max-md:sr-only">{t("view.button")}</span>
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)] p-4">
                        <p className="mb-3 text-sm font-semibold">{t("view.title")}</p>
                        {props.extra ? <div className="mb-4 border-b border-border pb-4">{props.extra}</div> : null}
                        <ViewPrefsFields device={props.device} />
                    </PopoverContent>
                </Popover>
            )}
        </div>
    );
}

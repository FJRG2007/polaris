"use client";

/**
 * A bump bar on the kitchen screen and the pass: the keys of a physical keypad
 * (or any keyboard) select the next or previous ticket, bump the selected one,
 * recall the last bump and scroll (`model/bump-bar` has the rules and the
 * defaults). The keys are this device's own, kept on it; "Keys" changes them.
 * Nothing is taken while somebody types, a dialog is open or a modifier is
 * held, so the rest of the page works as it always did.
 */

import { TOUCH } from "./touch";
import { useHospitalityT } from "./i18n";
import { Keyboard, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as bar from "../model/bump-bar";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    cn,
    settingType
} from "@polaris/ui";

const STORAGE_KEY = "hospitality:bumpKeys";

/** This device's keys: the defaults until it sets its own. */
export function useKeyMap(): [bar.KeyMap, (next: bar.KeyMap) => void] {
    const [map, setMap] = useState<bar.KeyMap>(bar.DEFAULT_KEY_MAP);
    useEffect(() => {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) setMap(bar.readKeyMap(JSON.parse(raw)));
        } catch {
            // Storage blocked or unreadable: the defaults.
        }
    }, []);
    return [
        map,
        (next) => {
            setMap(next);
            try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
            } catch {
                // Storage blocked: the choice lasts this visit.
            }
        }
    ];
}

/** Whether a dialog, menu or popover is open: the page behind it is not the bump bar's. */
function overlayOpen(): boolean {
    return (
        document.querySelector("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]") !==
        null
    );
}

/** Calls `on` for each key press that is the bump bar's. */
export function useBumpBar(
    map: bar.KeyMap,
    on: (press: NonNullable<bar.Pressed>) => void,
    enabled = true
): void {
    const latest = useRef(on);
    latest.current = on;
    useEffect(() => {
        if (!enabled) return;
        const listen = (event: KeyboardEvent) => {
            const el = event.target instanceof HTMLElement ? event.target : null;
            const press = bar.pressed(
                map,
                event,
                el
                    ? {
                          tag: el.tagName.toLowerCase(),
                          editable: el.isContentEditable,
                          role: el.getAttribute("role")
                      }
                    : null,
                overlayOpen()
            );
            if (!press) return;
            event.preventDefault();
            latest.current(press);
        };
        window.addEventListener("keydown", listen);
        return () => window.removeEventListener("keydown", listen);
    }, [map, enabled]);
}

/** Scrolls a list of tickets one page, as a bump bar's page buttons do. */
export function scrollPage(el: Element | null, direction: 1 | -1): void {
    el?.scrollBy({ top: direction * Math.max(80, el.clientHeight * 0.85), behavior: "smooth" });
}

/** The ring that says which ticket the bump bar is on; the ticket is also scrolled into view. */
export const SELECTED_RING = "ring-4 ring-primary ring-offset-2 ring-offset-background";

/** The card of the selected ticket scrolls into view when the selection moves. */
export function useScrollIntoView(selected: string | null, attribute: string): void {
    useEffect(() => {
        if (!selected) return;
        document
            .querySelector(`[${attribute}="${CSS.escape(selected)}"]`)
            ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, [selected, attribute]);
}

/** The "Keys" button and the dialog that sets each action's keys by pressing them. */
export function KeysButton(props: { map: bar.KeyMap; onChange: (next: bar.KeyMap) => void }) {
    const t = useHospitalityT();
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button
                className={TOUCH}
                variant="ghost"
                onClick={() => setOpen(true)}
                aria-label={t("kitchen.keys")}
                title={t("kitchen.keys")}
            >
                <Keyboard aria-hidden />
            </Button>
            {open ? <KeysDialog {...props} onClose={() => setOpen(false)} /> : null}
        </>
    );
}

function KeysDialog(props: {
    map: bar.KeyMap;
    onChange: (next: bar.KeyMap) => void;
    onClose: () => void;
}) {
    const t = useHospitalityT();
    const [listening, setListening] = useState<bar.BumpAction | null>(null);
    // The next key pressed goes to the action being set, and never to the page.
    useEffect(() => {
        if (!listening) return;
        const take = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.stopPropagation();
                setListening(null);
                return;
            }
            if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            props.onChange(bar.assignKey(props.map, listening, event.key));
            setListening(null);
        };
        window.addEventListener("keydown", take, true);
        return () => window.removeEventListener("keydown", take, true);
    }, [listening, props]);
    const changed = bar.BUMP_ACTIONS.some(
        (a) => props.map[a].join() !== bar.DEFAULT_KEY_MAP[a].join()
    );
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{t("kitchen.keysTitle")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <p className={settingType.hint}>{t("kitchen.keysHint")}</p>
                    <ul className="flex min-w-0 flex-col">
                        {bar.BUMP_ACTIONS.map((action) => (
                            <li
                                key={action}
                                className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border/60 py-2"
                            >
                                <span className="min-w-0 flex-[1_1_9rem] text-sm font-medium">
                                    {t(`kitchen.keyActions.${action}`)}
                                </span>
                                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                    {props.map[action].map((key) => (
                                        <kbd
                                            key={key}
                                            className="rounded border bg-muted px-1.5 py-0.5 text-xs font-semibold"
                                        >
                                            {bar.keyName(key)}
                                        </kbd>
                                    ))}
                                </span>
                                <Button
                                    className={cn("shrink-0", TOUCH)}
                                    variant={listening === action ? "primary" : "outline"}
                                    aria-pressed={listening === action}
                                    onClick={() =>
                                        setListening(listening === action ? null : action)
                                    }
                                >
                                    {listening === action
                                        ? t("kitchen.keyListening")
                                        : t("kitchen.keyAdd")}
                                </Button>
                                <Button
                                    className={cn("shrink-0", TOUCH)}
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t("kitchen.keyReset", {
                                        action: t(`kitchen.keyActions.${action}`)
                                    })}
                                    disabled={
                                        props.map[action].join() ===
                                        bar.DEFAULT_KEY_MAP[action].join()
                                    }
                                    onClick={() =>
                                        props.onChange(bar.resetAction(props.map, action))
                                    }
                                >
                                    <RotateCcw aria-hidden />
                                </Button>
                            </li>
                        ))}
                    </ul>
                    <p className={settingType.hint}>{t("kitchen.keysDigits")}</p>
                    <Button
                        className={cn("self-start", TOUCH)}
                        variant="outline"
                        disabled={!changed}
                        onClick={() => props.onChange(bar.DEFAULT_KEY_MAP)}
                    >
                        {t("kitchen.keysResetAll")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

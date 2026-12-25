"use client";

/**
 * Picking several controls and running them together, without an automation.
 *
 * Ctrl (Cmd on a Mac) and a click collects a press instead of running it; a long
 * press does the same on a phone, after which taps add and remove. The bar says
 * what is collected, runs all of it at once and then says how each went. Only a
 * control that could have been pressed can be picked: a disabled one is never
 * clicked, and the server checks each press again.
 */

import { Button } from "@polaris/ui";
import * as actions from "../actions";
import { usePlacesT } from "../use-places-t";
import * as kinds from "../../lib/device-kinds";
import { controlReason } from "./device-switch";
import { Check, Loader2, X } from "lucide-react";
import { createBatch } from "../../lib/press-batch";
import type { useDeviceAct } from "./use-device-act";
import * as selection from "../../lib/quick-selection";
import type { DeviceAction, DeviceCommand, DeviceView } from "../../lib/device-kinds";
import {
    useCallback,
    useEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
    type KeyboardEvent as ReactKeyboardEvent,
    type MouseEvent,
    type PointerEvent
} from "react";

const HOLD_MS = 500;
/** What a long press picks: a control inside an area that says it holds them. */
const CONTROL = '[data-quick-action] :is(button, [role="switch"])';

export function useQuickBatch(
    act: ReturnType<typeof useDeviceAct>["act"],
    scope: string,
    /** The devices as the screen holds them now, so a press collected a while
     *  ago runs against how its device is at this moment. */
    devices: readonly DeviceView[]
) {
    const t = usePlacesT();
    const [state, dispatch] = useReducer(selection.selectionReducer, selection.EMPTY_SELECTION);
    const [results, setResults] = useState<readonly selection.QuickResult[] | null>(null);
    const [running, setRunning] = useState(false);
    /** How the gesture under way asks to be taken. */
    const gesture = useRef({ modifier: false, held: false });
    const tapping = useRef(false);
    tapping.current = state.tapping;
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    /** The click that follows a long press, which has already been counted. */
    const swallow = useRef(false);

    const clear = useCallback(() => {
        dispatch({ type: "clear" });
        setResults(null);
    }, []);
    useEffect(clear, [scope, clear]);

    const active = state.presses.length > 0 || results !== null;
    useEffect(() => {
        if (!active) return;
        const key = (event: KeyboardEvent) => {
            // A dialog or menu closing takes its own Escape.
            if (event.key === "Escape" && !event.defaultPrevented) clear();
        };
        window.addEventListener("keydown", key);
        return () => window.removeEventListener("keydown", key);
    }, [active, clear]);
    useEffect(() => () => clearTimeout(timer.current), []);

    /** True when the press was collected, so it is not to be run now. */
    const collect = useCallback(
        (device: DeviceView, action: DeviceAction, command?: DeviceCommand): boolean => {
            const { modifier, held } = gesture.current;
            if (!modifier && !held && !tapping.current) return false;
            // A visitor's right is per button and already drawn on the control.
            if (controlReason(device, true, t)) return true;
            setResults(null);
            dispatch({ type: "toggle", press: { device, action, command }, held });
            return true;
        },
        [t]
    );

    const stopHold = () => clearTimeout(timer.current);
    const keys = (event: { ctrlKey: boolean; metaKey: boolean }) => ({
        modifier: event.ctrlKey || event.metaKey,
        held: false
    });
    /** Spread on the element around the controls. */
    const areaProps = {
        onPointerDownCapture: (event: PointerEvent) => {
            gesture.current = keys(event);
            swallow.current = false;
            stopHold();
            if (event.pointerType !== "touch") return;
            const control = (event.target as Element).closest<HTMLElement>(CONTROL);
            if (!control) return;
            // The card's own long press opens its menu; this one is the control's.
            event.stopPropagation();
            timer.current = setTimeout(() => {
                gesture.current = { modifier: false, held: true };
                control.click();
                gesture.current = { modifier: false, held: false };
                swallow.current = true;
            }, HOLD_MS);
        },
        onPointerUpCapture: stopHold,
        onPointerCancelCapture: stopHold,
        onKeyDownCapture: (event: ReactKeyboardEvent) => {
            gesture.current = keys(event);
        },
        onClickCapture: (event: MouseEvent) => {
            if (swallow.current && event.nativeEvent.isTrusted) {
                swallow.current = false;
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            if (!gesture.current.held) gesture.current = keys(event);
        },
        onContextMenuCapture: (event: MouseEvent) => {
            if (!(event.target as Element).closest(CONTROL)) return;
            // A long press on a control, or Ctrl-click where that is a right click.
            event.preventDefault();
            event.stopPropagation();
        }
    };

    const runAll = async () => {
        const presses = state.presses;
        clear();
        gesture.current = { modifier: false, held: false };
        setRunning(true);
        const send = createBatch(async (batch: unknown[]) => {
            const { answers } = await actions.operateDevicesAction({ presses: batch });
            return answers;
        });
        const outcome = await selection.runPresses(presses, ({ device, action, command }) =>
            act(
                devices.find((entry) => entry.id === device.id) ?? device,
                action,
                command,
                (deviceId, pressed, setting, where) =>
                    send({ deviceId, action: pressed, command: setting, where })
            )
        );
        setRunning(false);
        setResults(outcome);
    };

    const picked = useMemo(
        () => new Set(state.presses.map((press) => press.device.id)),
        [state.presses]
    );

    const name = (press: selection.QuickPress) =>
        `${press.device.name}: ${kinds.actionText(press.action, t)}`;
    const failed = results?.filter((result) => result.error).length ?? 0;
    const rows: readonly selection.QuickResult[] =
        results ?? state.presses.map((press) => ({ press }));
    const bar =
        state.presses.length === 0 && !running && results === null ? null : (
            <section
                aria-label={t("quickActions.title")}
                aria-live="polite"
                className="sticky bottom-3 z-30 flex max-h-[45vh] min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-3 shadow-lg"
            >
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex min-w-0 items-center gap-2 text-sm font-medium">
                        {running && <Loader2 className="size-4 shrink-0 animate-spin" />}
                        {running
                            ? t("quickActions.running")
                            : results
                              ? failed > 0
                                  ? t("quickActions.someFailed", { count: failed })
                                  : t("quickActions.allDone")
                              : t("quickActions.count", { count: state.presses.length })}
                    </p>
                    <div className="flex flex-wrap gap-2">
                        {!running && (
                            <Button size="sm" variant="outline" onClick={clear}>
                                {results ? t("quickActions.close") : t("quickActions.clear")}
                            </Button>
                        )}
                        {!results && !running && (
                            <Button size="sm" onClick={() => void runAll()}>
                                {t("quickActions.runAll")}
                            </Button>
                        )}
                    </div>
                </div>
                <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto text-xs">
                    {rows.map(({ press, error }) => (
                        <li
                            key={selection.pressSlot(press)}
                            className="flex min-w-0 items-start gap-1.5"
                        >
                            {results &&
                                (error ? (
                                    <X className="size-3.5 shrink-0 text-danger-ink" />
                                ) : (
                                    <Check className="size-3.5 shrink-0 text-success" />
                                ))}
                            <span className="min-w-0 break-words">
                                {name(press)}
                                {results ? (
                                    <span
                                        className={
                                            error ? "text-danger-ink" : "text-muted-foreground"
                                        }
                                    >
                                        {" - "}
                                        {error ?? t("quickActions.ok")}
                                    </span>
                                ) : null}
                            </span>
                        </li>
                    ))}
                </ul>
            </section>
        );

    return { collect, picked, areaProps, bar };
}

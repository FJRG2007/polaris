"use client";

/**
 * The session on a phone or tablet: touch drives the remote pointer, a hidden
 * field carries the on-screen keyboard, and a bottom bar holds what a mouse
 * and a physical keyboard would otherwise give - the keyboard itself, paste,
 * copy, a right click and the way back to a fitted desktop.
 *
 * Everything that has to count as part of a tap (focusing the field so the
 * keyboard opens, reading or writing the clipboard on iOS) runs synchronously
 * inside the click handler, before any await.
 */

import { useRemoteT } from "./i18n";
import type { Engine } from "./engines";
import * as gestures from "./touch-gestures";
import { Button, useToast } from "@polaris/ui";
import { diffTyped, SENTINEL } from "./phone-keyboard";
import { ClipboardPaste, Copy, Keyboard, MousePointer2, MousePointerClick, Scan } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from "react";

const COARSE = "(pointer: coarse)";

/** Whether the main pointer is a finger, following the device as it changes. */
export function useCoarsePointer(): boolean {
    const [coarse, setCoarse] = useState(false);
    useEffect(() => {
        const query = window.matchMedia?.(COARSE);
        if (!query) return;
        setCoarse(query.matches);
        const onChange = () => setCoarse(query.matches);
        query.addEventListener("change", onChange);
        return () => query.removeEventListener("change", onChange);
    }, []);
    return coarse;
}

interface TouchControls {
    readonly view: gestures.View;
    readonly cursor: gestures.Point | null;
    readonly mode: gestures.TouchMode;
    readonly rightNext: boolean;
    toggleMode(): void;
    toggleRightNext(): void;
    fit(): void;
}

const pointsOf = (list: TouchList, box: DOMRect): gestures.Point[] => Array.from(list, (touch) => ({ x: touch.clientX - box.left, y: touch.clientY - box.top }));

/**
 * Feeds the viewport's touches through the gesture machine and sends what
 * comes back to the engine. Listens in the capture phase and keeps every touch
 * from the engine's own handlers, which would otherwise read it a second time.
 */
export function useTouchControls(viewport: RefObject<HTMLDivElement | null>, engine: RefObject<Engine | null>, active: boolean): TouchControls {
    const state = useRef<gestures.GestureState>(gestures.initialGesture("direct", { width: 0, height: 0 }));
    const [view, setView] = useState<gestures.View>(gestures.FITTED);
    const [cursor, setCursor] = useState<gestures.Point | null>(null);
    const [mode, setMode] = useState<gestures.TouchMode>("direct");
    const [rightNext, setRightNext] = useState(false);
    const rightArmed = useRef(false);
    // The button a remapped press went down with, so its release matches it.
    const held = useRef<number | null>(null);

    const emit = useCallback(
        (out: readonly gestures.GestureOutput[]) => {
            const box = viewport.current?.getBoundingClientRect();
            const target = engine.current;
            for (const step of out) {
                if (step.kind === "view") {
                    setView(step.view);
                    continue;
                }
                if (step.kind === "cursor") {
                    setCursor(step.at);
                    continue;
                }
                if (!box || !target) continue;
                const x = box.left + step.at.x;
                const y = box.top + step.at.y;
                const zoom = state.current.view.zoom;
                if (step.kind === "wheel") target.wheel(x, y, step.dx, step.dy, zoom);
                else if (step.kind === "move") target.pointer("move", x, y, 0, zoom);
                else if (step.kind === "down") {
                    const button = step.button === 0 && rightArmed.current ? 2 : step.button;
                    held.current = button;
                    target.pointer("down", x, y, button, zoom);
                } else {
                    const button = held.current ?? step.button;
                    held.current = null;
                    target.pointer("up", x, y, button, zoom);
                    if (rightArmed.current) {
                        rightArmed.current = false;
                        setRightNext(false);
                    }
                }
            }
        },
        [engine, viewport]
    );

    const run = useCallback(
        (step: gestures.Step) => {
            state.current = step.state;
            emit(step.out);
        },
        [emit]
    );

    useEffect(() => {
        const element = viewport.current;
        if (!element || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(() => {
            state.current = gestures.resized(state.current, { width: element.clientWidth, height: element.clientHeight });
            setView(state.current.view);
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [viewport]);

    useEffect(() => {
        const element = viewport.current;
        if (!element || !active) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const hold = (event: TouchEvent) => {
            // No scrolling, no zooming the page, no mouse events made up from the touch.
            if (event.cancelable) event.preventDefault();
            event.stopPropagation();
            return element.getBoundingClientRect();
        };
        const onStart = (event: TouchEvent) => {
            const box = hold(event);
            run(gestures.touchStart(state.current, pointsOf(event.touches, box), Date.now()));
            clearTimeout(timer);
            if (event.touches.length === 1) timer = setTimeout(() => run(gestures.touchHeld(state.current, Date.now())), gestures.LONG_PRESS_MS + 20);
        };
        const onMove = (event: TouchEvent) => run(gestures.touchMove(state.current, pointsOf(event.touches, hold(event))));
        const onEnd = (event: TouchEvent) => {
            clearTimeout(timer);
            run(gestures.touchEnd(state.current, pointsOf(event.touches, hold(event)), Date.now()));
        };
        const onCancel = (event: TouchEvent) => {
            clearTimeout(timer);
            hold(event);
            run(gestures.touchCancel(state.current));
        };
        const listen = { capture: true, passive: false } as const;
        element.addEventListener("touchstart", onStart, listen);
        element.addEventListener("touchmove", onMove, listen);
        element.addEventListener("touchend", onEnd, listen);
        element.addEventListener("touchcancel", onCancel, listen);
        return () => {
            clearTimeout(timer);
            element.removeEventListener("touchstart", onStart, listen);
            element.removeEventListener("touchmove", onMove, listen);
            element.removeEventListener("touchend", onEnd, listen);
            element.removeEventListener("touchcancel", onCancel, listen);
            run(gestures.touchCancel(state.current));
        };
    }, [active, run, viewport]);

    const toggleMode = useCallback(() => {
        const next = state.current.mode === "direct" ? "trackpad" : "direct";
        state.current = gestures.withMode(state.current, next);
        setMode(next);
        setCursor(next === "trackpad" ? state.current.cursor : null);
    }, []);

    const toggleRightNext = useCallback(() => {
        rightArmed.current = !rightArmed.current;
        setRightNext(rightArmed.current);
    }, []);

    const fit = useCallback(() => {
        state.current = gestures.withView(state.current, gestures.FITTED);
        setView(gestures.FITTED);
    }, []);

    return { view, cursor: mode === "trackpad" ? cursor : null, mode, rightNext, toggleMode, toggleRightNext, fit };
}

// Keys a phone keyboard sends as real keydowns that the field itself cannot turn into text.
const PASSED_KEYS = new Set(["Enter", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "Home", "End", "PageUp", "PageDown"]);
// Past this the field is put back to the sentinel, so it never grows without bound.
const FIELD_LIMIT = 100;

/**
 * The hidden field the phone keyboard types into. What changed in it since the
 * last input is sent as text and backspaces, then it goes back to the sentinel
 * between words, so autocorrect replacing a whole word still arrives right.
 */
export function PhoneKeyboardField({ field, engine, label }: { field: RefObject<HTMLTextAreaElement | null>; engine: RefObject<Engine | null>; label: string }) {
    const previous = useRef(SENTINEL);
    const composing = useRef(false);

    const reset = (element: HTMLTextAreaElement) => {
        element.value = SENTINEL;
        previous.current = SENTINEL;
        element.setSelectionRange(SENTINEL.length, SENTINEL.length);
    };

    const onInput = (event: FormEvent<HTMLTextAreaElement>) => {
        const element = event.currentTarget;
        const typed = diffTyped(previous.current, element.value);
        previous.current = element.value;
        const target = engine.current;
        if (target) {
            for (let index = 0; index < typed.backspaces; index++) {
                target.sendKey({ code: "Backspace", down: true });
                target.sendKey({ code: "Backspace", down: false });
            }
            if (typed.text) target.sendText(typed.text);
        }
        if (!composing.current && (element.value.length < SENTINEL.length || element.value.length > FIELD_LIMIT || typed.text.endsWith(" ") || typed.text.endsWith("\n"))) reset(element);
    };

    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (composing.current || !PASSED_KEYS.has(event.key)) return;
        event.preventDefault();
        const code = event.code || event.key;
        engine.current?.sendKey({ code, down: true });
        engine.current?.sendKey({ code, down: false });
    };

    return (
        <textarea
            ref={field}
            aria-label={label}
            defaultValue={SENTINEL}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            // 16px keeps iOS from zooming the page when the field takes focus.
            className="pointer-events-none fixed bottom-0 start-0 size-px resize-none overflow-hidden border-0 bg-transparent p-0 text-base text-transparent opacity-0"
            onFocus={(event) => reset(event.currentTarget)}
            onInput={onInput}
            onKeyDown={onKeyDown}
            onCompositionStart={() => (composing.current = true)}
            onCompositionEnd={() => (composing.current = false)}
            onPaste={(event) => {
                event.preventDefault();
                const text = event.clipboardData.getData("text/plain");
                if (text) engine.current?.sendText(text);
            }}
        />
    );
}

/** Keeps the keyboard open and focus where it was when a bar button is pressed. */
const keepFocus = (event: { preventDefault(): void }) => event.preventDefault();

/** The bar under the desktop on a touch screen. */
export function PhoneToolbar({ engine, controls }: { engine: RefObject<Engine | null>; controls: TouchControls }) {
    const t = useRemoteT();
    const toast = useToast();
    const field = useRef<HTMLTextAreaElement>(null);
    const [typing, setTyping] = useState(false);

    useEffect(() => {
        const element = field.current;
        if (!element) return;
        const onFocus = () => setTyping(true);
        const onBlur = () => setTyping(false);
        element.addEventListener("focus", onFocus);
        element.addEventListener("blur", onBlur);
        return () => {
            element.removeEventListener("focus", onFocus);
            element.removeEventListener("blur", onBlur);
        };
    }, []);

    const toggleKeyboard = () => {
        const element = field.current;
        if (!element) return;
        if (document.activeElement === element) element.blur();
        else element.focus({ preventScroll: true });
    };

    const paste = () => {
        // Read inside the tap; a browser that refuses still lets the keyboard field take a paste.
        const read = navigator.clipboard?.readText?.();
        if (!read) {
            toast.show({ title: t("session.phone.pasteBlocked") });
            return;
        }
        read.then(
            (text) => {
                if (text) engine.current?.sendText(text);
                else toast.show({ title: t("session.phone.pasteEmpty") });
            },
            () => toast.show({ title: t("session.phone.pasteBlocked") })
        );
    };

    const copy = () => {
        const pending = engine.current?.copy();
        if (!pending) return;
        void pending.then((result) => {
            const title = result === "copied" ? t("session.phone.copied") : result === "empty" ? t("session.phone.copyEmpty") : t("session.phone.copyFailed");
            toast.show({ title });
        });
    };

    const zoomed = controls.view.zoom > 1;
    const item = "shrink-0";
    const label = "hidden sm:inline";
    return (
        <div role="toolbar" aria-label={t("session.phone.toolbar")} className="flex h-12 shrink-0 items-center gap-1 overflow-x-auto border-t border-border px-2">
            <PhoneKeyboardField field={field} engine={engine} label={t("session.phone.typingField")} />
            <Button variant={typing ? "secondary" : "ghost"} size="sm" className={item} aria-pressed={typing} aria-label={t("session.phone.keyboard")} title={t("session.phone.keyboard")} onMouseDown={keepFocus} onClick={toggleKeyboard}>
                <Keyboard className="size-4 shrink-0" aria-hidden />
                <span className={label}>{t("session.phone.keyboard")}</span>
            </Button>
            <Button variant="ghost" size="sm" className={item} aria-label={t("session.phone.paste")} title={t("session.phone.paste")} onMouseDown={keepFocus} onClick={paste}>
                <ClipboardPaste className="size-4 shrink-0" aria-hidden />
                <span className={label}>{t("session.phone.paste")}</span>
            </Button>
            <Button variant="ghost" size="sm" className={item} aria-label={t("session.phone.copy")} title={t("session.phone.copyHint")} onMouseDown={keepFocus} onClick={copy}>
                <Copy className="size-4 shrink-0" aria-hidden />
                <span className={label}>{t("session.phone.copy")}</span>
            </Button>
            <Button variant={controls.rightNext ? "secondary" : "ghost"} size="sm" className={item} aria-pressed={controls.rightNext} aria-label={t("session.phone.rightClick")} title={t("session.phone.rightClickHint")} onMouseDown={keepFocus} onClick={controls.toggleRightNext}>
                <MousePointerClick className="size-4 shrink-0" aria-hidden />
                <span className={label}>{t("session.phone.rightClick")}</span>
            </Button>
            <Button variant={controls.mode === "trackpad" ? "secondary" : "ghost"} size="sm" className={item} aria-pressed={controls.mode === "trackpad"} aria-label={t("session.phone.trackpad")} title={t("session.phone.trackpadHint")} onMouseDown={keepFocus} onClick={controls.toggleMode}>
                <MousePointer2 className="size-4 shrink-0" aria-hidden />
                <span className={label}>{t("session.phone.trackpad")}</span>
            </Button>
            <Button variant="ghost" size="sm" className={item} disabled={!zoomed} aria-label={t("session.phone.fit")} title={t("session.phone.fitHint")} onMouseDown={keepFocus} onClick={controls.fit}>
                <Scan className="size-4 shrink-0" aria-hidden />
                <span className={label}>{t("session.phone.fit")}</span>
            </Button>
        </div>
    );
}

/** The trackpad cursor, drawn over the desktop where the next tap will click. */
export function TrackpadCursor({ at }: { at: gestures.Point | null }) {
    if (!at) return null;
    return <div aria-hidden className="pointer-events-none absolute z-10 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-primary" style={{ left: at.x, top: at.y }} />;
}

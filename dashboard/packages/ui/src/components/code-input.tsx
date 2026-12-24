"use client";

/**
 * The boxes a code of a known number of digits is typed into: one Polaris sent,
 * one from an authenticator app, a PIN, or a chat lock code. One box per digit.
 *
 * The boxes are only drawn. Underneath them is one real, transparent input that
 * holds the whole code, the technique of input-otp (github.com/guilhermerodz/input-otp,
 * what shadcn/ui's InputOTP wraps): paste, an SMS or password-manager autofill,
 * a phone keyboard and a screen reader all meet an ordinary text field, with one
 * label and one tab stop, instead of six inputs that each break paste and
 * Backspace in their own way.
 *
 * What the caret does, so a wrong digit is fixed without retyping the rest:
 * - the box being typed into is selected, so a digit replaces what it holds and
 *   the next box is selected after it; clicking or tapping any filled box, or the
 *   arrows, Home and End, move there;
 * - Backspace on the empty box after the code deletes the last digit and moves
 *   back; on a filled box it deletes that digit, closes the gap, and leaves the
 *   caret where it was, so the next digit typed goes back in its place;
 * - a paste of a whole code fills every box wherever the caret is; a shorter one
 *   fills from the caret on. Spaces and dashes in it ("123 456") are dropped.
 *
 * Digits unless told otherwise (`alphabet`: hex or letters and digits, kept upper
 * case). Anything else, a space among it, is refused before it lands, so the caret never
 * jumps. No `maxLength` on the element on purpose: the browser truncates a paste
 * before anything sees it, which would cut "123 456" to "123 45". The length is
 * enforced here instead. A code reads left to right in every language, like the
 * numbers it is made of, so the boxes do not mirror.
 *
 * The row is centered in whatever holds it. Each box is a square that grows with
 * the space up to 3rem and narrows below 2.5rem without getting shorter, so the
 * row spans a narrow dialog edge to edge, sits centered in a wide card, and a
 * long code still fits a phone. Callers give it a width, never a box size.
 *
 * With `autoSubmit`, the boxes submit their form the moment the last digit lands,
 * typed, pasted or autofilled, once. Only where the code is the last thing the
 * form asks for: a form with another field after it waits for its button.
 */

import { Eye, EyeOff } from "lucide-react";
import { cn } from "../lib/cn";
import { useUiStrings } from "../lib/ui-strings";
import { Input, type InputProps } from "./input";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import {
    CODE_LENGTH,
    codeClean,
    codeDigits,
    exampleCode,
    isWholeCode,
    justCompleted,
    pasteInto,
    settleSelection,
    sharedStart,
    slotAt,
    submitOwnForm,
    type CodeAlphabet,
    type CodeSelection
} from "./code-boxes";

export {
    CODE_LENGTH,
    codeClean,
    codeDigits,
    exampleCode,
    isWholeCode,
    justCompleted,
    pasteInto,
    settleSelection,
    slotAt,
    submitOwnForm,
    type CodeAlphabet,
    type CodeSelection
};

/** What a hidden digit is drawn as. */
const HIDDEN_DIGIT = "•"; // i18n-ignore a dot, not a word

export type CodeInputProps = Omit<InputProps, "value" | "onChange" | "type" | "maxLength"> & {
    value: string;
    onValueChange: (value: string) => void;
    ref?: Ref<HTMLInputElement>;
    /** How many digits the code has. */
    length?: number;
    /** What the code is made of; digits unless said. */
    alphabet?: CodeAlphabet;
    /** A wider gap after every this many boxes, for a code shown in parts
     *  ("ABCD-EFGH"). */
    group?: number;
    /** Drawn as dots, with the show/hide toggle - for a code that is a secret. */
    masked?: boolean;
    /** Submit the form once the last digit is typed. */
    autoSubmit?: boolean;
    /** On by default: a code box appears because a code was just sent, so
     *  the next thing anybody does is type it. Off only where it shares a
     *  screen with a field that comes first. */
    autoFocus?: boolean;
    /** One box per digit, on by default. Off only where the length is not known
     *  (a PIN from before its length was recorded): then it is one plain box,
     *  since drawing six boxes would claim a length. */
    boxes?: boolean;
};

export function CodeInput({ boxes = true, ...props }: CodeInputProps) {
    return boxes ? <CodeBoxes {...props} /> : <PlainCodeInput {...props} />;
}

/** The single box, for a code whose length is not known. */
function PlainCodeInput({
    value,
    onValueChange,
    length = CODE_LENGTH,
    masked = false,
    autoSubmit = false,
    autoFocus = true,
    alphabet = "digits",
    group: _group,
    ...props
}: Omit<CodeInputProps, "boxes">) {
    return (
        <Input
            inputMode={alphabet === "digits" ? "numeric" : "text"}
            autoComplete={masked ? "off" : "one-time-code"}
            placeholder={alphabet === "digits" ? exampleCode(length) : undefined}
            autoFocus={autoFocus}
            {...props}
            type={masked ? "password" : "text"}
            value={value}
            onChange={(event) => {
                const next = codeDigits(event.target.value, length, alphabet);
                onValueChange(next);
                if (autoSubmit && justCompleted(value, next, length))
                    submitOwnForm(event.currentTarget);
            }}
        />
    );
}

function CodeBoxes({
    value,
    onValueChange,
    length = CODE_LENGTH,
    masked = false,
    autoSubmit = false,
    autoFocus = true,
    alphabet = "digits",
    group,
    className,
    ref,
    disabled,
    readOnly,
    onFocus,
    onBlur,
    onKeyDown,
    onPaste,
    onClick,
    onSelect,
    style,
    ...props
}: Omit<CodeInputProps, "boxes">) {
    const words = useUiStrings();
    const input = useRef<HTMLInputElement | null>(null);
    const slots = useRef<(HTMLDivElement | null)[]>([]);
    const inserting = useRef(false);
    const emitted = useRef<string | null>(null);
    const [focused, setFocused] = useState(false);
    const [revealed, setRevealed] = useState(false);
    const [selection, setSelection] = useState<CodeSelection>([0, 0]);
    const code = codeDigits(value, length, alphabet);

    const attach = useCallback(
        (node: HTMLInputElement | null) => {
            input.current = node;
            if (typeof ref === "function") ref(node);
            else if (ref) ref.current = node;
        },
        [ref]
    );

    /** Put the selection where it belongs for `filled` digits, now and again
     *  after React has put the value back - a refused character resets the
     *  element's value, which drops the caret at the end. */
    const place = useCallback(
        (start: number, end: number, filled: number) => {
            const [from, to] = settleSelection(start, end, filled, length, inserting.current);
            setSelection((shown) => (shown[0] === from && shown[1] === to ? shown : [from, to]));
            const apply = () => {
                const node = input.current;
                if (!node || node.ownerDocument.activeElement !== node) return;
                if (node.selectionStart !== from || node.selectionEnd !== to)
                    node.setSelectionRange(from, to);
            };
            apply();
            queueMicrotask(apply);
        },
        [length]
    );

    // A value the caller replaced (cleared after a refusal) keeps the caret inside
    // it. One these boxes sent already has its caret placed.
    useLayoutEffect(() => {
        if (emitted.current === code) return;
        emitted.current = code;
        const node = input.current;
        if (!node || node.ownerDocument.activeElement !== node) return;
        const start = node.selectionStart ?? code.length;
        place(start, node.selectionEnd ?? start, code.length);
    }, [code, place]);

    const commit = (next: string, caret: number, node: HTMLInputElement) => {
        emitted.current = next;
        if (next !== code) onValueChange(next);
        place(caret, caret, next.length);
        if (autoSubmit && justCompleted(code, next, length)) submitOwnForm(node);
    };

    const fromSelection = (node: HTMLInputElement) => {
        const start = node.selectionStart ?? code.length;
        place(start, node.selectionEnd ?? start, code.length);
    };

    const invalid = props["aria-invalid"] === true || props["aria-invalid"] === "true";
    const many = length > 8;
    // As wide as the boxes at their largest, so a masked row and its eye button
    // stay together and are centered as one group.
    const rowWidth = `${length * 3 + (length - 1) * (many ? 0.25 : 0.5)}rem`;
    const [from, to] = selection;

    const cells: ReactNode[] = [];
    for (let index = 0; index < length; index += 1) {
        const digit = code[index] ?? "";
        const active = focused && (to - from > 1 ? index >= from && index < to : index === from);
        const caret = focused && from === to && index === from;
        cells.push(
            <div
                key={index}
                ref={(node) => {
                    slots.current[index] = node;
                }}
                data-slot={index}
                data-active={active || undefined}
                className={cn(
                    "relative flex aspect-square min-h-10 min-w-0 max-w-12 flex-1 basis-0 items-center justify-center rounded-md border bg-field text-lg font-medium tabular-nums text-foreground transition-colors duration-fast",
                    invalid ? "border-danger" : "border-border",
                    active &&
                        (invalid ? "ring-1 ring-danger" : "border-primary ring-1 ring-primary"),
                    group && index > 0 && index % group === 0 && "ms-2"
                )}
            >
                {digit ? (masked && !revealed ? HIDDEN_DIGIT : digit) : null}
                {caret ? (
                    <span
                        aria-hidden
                        className={cn(
                            "pointer-events-none absolute h-1/2 w-px animate-pulse bg-foreground",
                            digit ? "start-1" : null
                        )}
                    />
                ) : null}
            </div>
        );
    }

    const field = (
        <div
            dir="ltr"
            className={cn(
                "relative flex w-full min-w-0 items-start justify-center",
                many ? "gap-1" : "gap-2",
                disabled && "cursor-not-allowed opacity-50",
                masked ? "flex-1" : className
            )}
            style={masked ? { maxWidth: rowWidth } : undefined}
        >
            {cells}
            <input
                inputMode={alphabet === "digits" ? "numeric" : "text"}
                autoComplete={masked ? "off" : "one-time-code"}
                placeholder={alphabet === "digits" ? exampleCode(length) : undefined}
                autoFocus={autoFocus}
                {...props}
                ref={attach}
                disabled={disabled}
                readOnly={readOnly}
                type={masked && !revealed ? "password" : "text"}
                value={code}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize={alphabet === "digits" ? "off" : "characters"}
                className="absolute inset-0 z-10 h-full w-full cursor-text border-0 bg-transparent p-0 font-mono text-base text-transparent caret-transparent outline-none placeholder:text-transparent selection:bg-transparent focus-visible:outline-none disabled:cursor-not-allowed"
                style={{ letterSpacing: "-0.5em", ...style }}
                onFocus={(event) => {
                    setFocused(true);
                    inserting.current = false;
                    place(code.length, code.length, code.length);
                    onFocus?.(event);
                }}
                onBlur={(event) => {
                    setFocused(false);
                    inserting.current = false;
                    onBlur?.(event);
                }}
                onSelect={(event) => {
                    fromSelection(event.currentTarget);
                    onSelect?.(event);
                }}
                onClick={(event) => {
                    const spans = slots.current.map((slot) => {
                        const box = slot?.getBoundingClientRect();
                        return [box?.left ?? 0, box?.right ?? 0] as const;
                    });
                    const at = slotAt(event.clientX, spans);
                    inserting.current = false;
                    place(at, at, code.length);
                    onClick?.(event);
                }}
                onKeyDown={(event) => {
                    onKeyDown?.(event);
                    if (event.defaultPrevented) return;
                    const { key } = event;
                    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
                    // A letter or a space never lands, so the caret never moves for it.
                    if (plain && key.length === 1 && !codeClean(key, alphabet)) {
                        event.preventDefault();
                        return;
                    }
                    if (!plain || event.shiftKey) return;
                    const last = Math.min(code.length, length - 1);
                    const target =
                        key === "ArrowLeft"
                            ? to - from > 1
                                ? from
                                : from - 1
                            : key === "ArrowRight"
                              ? to - from > 1
                                  ? to - 1
                                  : from + 1
                              : key === "Home" || key === "ArrowUp"
                                ? 0
                                : key === "End" || key === "ArrowDown"
                                  ? last
                                  : null;
                    if (target === null) return;
                    event.preventDefault();
                    inserting.current = false;
                    const at = Math.max(0, Math.min(target, last));
                    place(at, at, code.length);
                }}
                onPaste={(event) => {
                    onPaste?.(event);
                    if (event.defaultPrevented || readOnly || disabled) return;
                    event.preventDefault();
                    const node = event.currentTarget;
                    const pasted = pasteInto(
                        code,
                        node.selectionStart ?? from,
                        node.selectionEnd ?? to,
                        event.clipboardData.getData("text"),
                        length,
                        alphabet
                    );
                    if (!pasted) return;
                    inserting.current = false;
                    commit(pasted.value, pasted.caret, node);
                }}
                onChange={(event) => {
                    const node = event.currentTarget;
                    const raw = node.value;
                    const caret = node.selectionStart ?? raw.length;
                    if (codeClean(raw, alphabet).length <= length) {
                        // Typing, deleting, select-all and type, a code autofilled into the empty boxes.
                        const next = codeDigits(raw, length, alphabet);
                        const at = codeDigits(raw.slice(0, caret), length, alphabet).length;
                        inserting.current = next.length < code.length && at < next.length;
                        commit(next, at, node);
                        return;
                    }
                    // More digits than the code holds: something was dropped in over
                    // what was there (an autofill, a paste the keyboard inserted itself).
                    const tail = raw.length - caret;
                    const start = sharedStart(raw.slice(0, caret), code);
                    const end = Math.max(start, code.length - tail);
                    const pasted = pasteInto(
                        code,
                        start,
                        end,
                        raw.slice(start, caret),
                        length,
                        alphabet
                    );
                    inserting.current = false;
                    if (pasted) commit(pasted.value, pasted.caret, node);
                    else place(caret, caret, code.length);
                }}
            />
        </div>
    );

    if (!masked) return field;

    return (
        <div className={cn("flex w-full min-w-0 items-center justify-center gap-1.5", className)}>
            {field}
            <button
                type="button"
                tabIndex={-1}
                disabled={disabled}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setRevealed((shown) => !shown)}
                className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed"
                aria-label={revealed ? words.hidePassword : words.showPassword}
                title={revealed ? words.hidePassword : words.showPassword}
            >
                {revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
        </div>
    );
}

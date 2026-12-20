"use client";

/**
 * Text input primitive with the shared field styling. Password fields get a
 * working show/hide eye automatically, so every form gets the same behavior for
 * free just by using <Input type="password" />. A date, a time or a date and time
 * is drawn as Polaris's own calendar field (`DateInput`) instead of the
 * browser's control, with the same value strings and `event.target.value`.
 */

import { cn } from "../lib/cn";
import { Dices, Eye, EyeOff } from "lucide-react";
import { DateInput, type DateInputChange, type DateInputMode, type DateInputProps } from "./date-input";
import {
    forwardRef,
    useEffect,
    useRef,
    useState,
    type ChangeEvent,
    type InputHTMLAttributes
} from "react";
import { generatePasswordFor, type PasswordPolicy, type PasswordPolicyName } from "@polaris/core/password-policy";
import { useUiStrings } from "../lib/ui-strings";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
    /**
     * A field with no edges of its own, because something around it already is
     * the field - a search row with the magnifier and the spinner in it, a
     * title that is the heading it edits.
     *
     * It exists as a prop rather than as four classes at each call site because
     * one of those four has to be `focus-visible:outline-none`, and getting that
     * wrong is invisible until somebody opens the thing: the application's focus
     * ring is an outline (tokens.css), so the Tailwind `ring-0` people reach for
     * suppresses nothing and the ring is drawn around an invisible field, inside
     * a container that was already showing where the caret is.
     */
    bare?: boolean;
    /**
     * Offer a "Generate" button on a password field, filling a strong password made
     * for this context: a policy name (`account`, `wifi`, `generic`) or a policy
     * object. Only for a field where the person CHOOSES a password - never for one
     * where they type an existing secret.
     */
    generate?: PasswordPolicyName | PasswordPolicy;
    /**
     * Called with the generated value. Give it when the field has a repeat twin so
     * both are filled; without it the field is filled through its own `onChange`.
     */
    onGenerate?: (value: string) => void;
    /**
     * The `name` of a repeat field in the same form that generating also fills, for
     * a form that reads its fields on submit and has no state to set. A field with
     * state uses `onGenerate` instead.
     */
    twinName?: string;
}

/**
 * A field reads as a recess in the surface rather than a raised card: a slightly
 * darker fill and a hairline edge that firms up on hover. The focus ring is the
 * application's one ring (tokens.css), so nothing is restated here.
 */
const baseClass =
    "flex h-8 w-full rounded-md border border-border bg-field px-2.5 text-[0.8125rem] text-foreground transition-colors duration-fast placeholder:text-foreground-subtle hover:border-border-strong focus:border-border-strong disabled:cursor-not-allowed disabled:opacity-50";

/** What a `bare` field turns off. The container is the field, and it is the one
 *  that says where the caret is. */
const bareClass =
    "border-0 bg-transparent px-0 shadow-none hover:border-0 focus:border-0 focus-visible:outline-none";

/** Through the native setter and an input event, so a controlled field's own
 *  onChange runs and an uncontrolled one simply holds the value. */
function setNativeValue(input: HTMLInputElement | null, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!input || !setter) return;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The native types drawn as `DateInput`, and the mode each one becomes. */
const DATE_MODES: Readonly<Record<string, DateInputMode>> = {
    date: "date",
    "datetime-local": "datetime",
    time: "time"
};

const asText = (value: InputHTMLAttributes<HTMLInputElement>["value"]) =>
    value === undefined || value === null ? undefined : String(value);

export const Input = forwardRef<HTMLInputElement, InputProps>(
    ({ className, type, bare, generate, onGenerate, twinName, ...props }, ref) => {
        const [revealed, setRevealed] = useState(false);
        const [announce, setAnnounce] = useState("");
        const box = useRef<HTMLDivElement>(null);
        const announceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
        const words = useUiStrings();
        const isPassword = type === "password";
        const canGenerate =
            isPassword && generate !== undefined && !props.disabled && !props.readOnly;

        // A pending announcement never lands on a field that is gone.
        useEffect(() => () => clearTimeout(announceTimer.current), []);

        function fill() {
            const made = generatePasswordFor(generate);
            if (made === null) return;
            if (onGenerate) onGenerate(made);
            else {
                const input = box.current?.querySelector("input") ?? null;
                setNativeValue(input, made);
                const twin = twinName ? input?.form?.elements.namedItem(twinName) : null;
                if (twin instanceof HTMLInputElement) setNativeValue(twin, made);
            }
            setRevealed(true);
            setAnnounce("");
            clearTimeout(announceTimer.current);
            announceTimer.current = setTimeout(() => setAnnounce(words.passwordGenerated), 100);
        }

        const dateMode = type ? DATE_MODES[type] : undefined;
        if (dateMode) {
            const { onChange, onBlur } = props;
            return (
                <DateInput
                    mode={dateMode}
                    value={asText(props.value)}
                    defaultValue={asText(props.defaultValue)}
                    // Callers read `event.target.value` (and `name`), which is all a
                    // DateInput change carries.
                    onChange={
                        onChange
                            ? (event: DateInputChange) =>
                                  onChange(event as unknown as ChangeEvent<HTMLInputElement>)
                            : undefined
                    }
                    onBlur={onBlur ? () => onBlur({} as never) : undefined}
                    name={props.name}
                    id={props.id}
                    min={asText(props.min)}
                    max={asText(props.max)}
                    step={props.step}
                    required={props.required}
                    disabled={props.disabled || props.readOnly}
                    placeholder={props.placeholder}
                    className={className}
                    autoFocus={props.autoFocus}
                    title={props.title}
                    aria-label={props["aria-label"]}
                    aria-labelledby={props["aria-labelledby"]}
                    aria-describedby={props["aria-describedby"]}
                    aria-invalid={props["aria-invalid"] as DateInputProps["aria-invalid"]}
                />
            );
        }

        const field = (
            <input
                ref={ref}
                type={isPassword && revealed ? "text" : type}
                className={cn(
                    baseClass,
                    bare && bareClass,
                    isPassword && (canGenerate ? "pe-16" : "pe-9"),
                    className
                )}
                {...props}
            />
        );

        if (!isPassword) return field;

        return (
            <div ref={box} className="relative">
                {field}
                {canGenerate ? (
                    <>
                        <button
                            type="button"
                            onClick={fill}
                            className="absolute inset-y-0 end-7 flex w-6 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                            aria-label={words.generatePassword}
                            title={words.generatePassword}
                        >
                            <Dices className="size-4" />
                        </button>
                        <span role="status" className="sr-only">
                            {announce}
                        </span>
                    </>
                ) : null}
                <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setRevealed((value) => !value)}
                    className="absolute inset-y-0 end-1 flex w-6 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                    aria-label={revealed ? words.hidePassword : words.showPassword}
                    title={revealed ? words.hidePassword : words.showPassword}
                >
                    {revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
            </div>
        );
    }
);
Input.displayName = "Input";

"use client";

/**
 * The `Input` the application imports. A date, a time or a date and time is
 * drawn as Polaris's own calendar field (`DateInput`) instead of the browser's
 * control, with the same value strings and `event.target.value`; every other
 * type is the plain field from `./input`.
 *
 * It lives apart from `./input` on purpose: the calendar pulls in a popover, the
 * translations and the core package, and the browser extension compiles the
 * plain `Input` on its own without any of them.
 */

import { Input as PlainInput, type InputProps } from "./input";
import { DateInput, type DateInputChange, type DateInputMode, type DateInputProps } from "./date-input";
import { forwardRef, type ChangeEvent, type InputHTMLAttributes } from "react";

export type { InputProps };

/** The native types drawn as `DateInput`, and the mode each one becomes. */
const DATE_MODES: Readonly<Record<string, DateInputMode>> = {
    date: "date",
    "datetime-local": "datetime",
    time: "time"
};

const asText = (value: InputHTMLAttributes<HTMLInputElement>["value"]) =>
    value === undefined || value === null ? undefined : String(value);

export const Input = forwardRef<HTMLInputElement, InputProps>((props, ref) => {
    const dateMode = props.type ? DATE_MODES[props.type] : undefined;
    if (!dateMode) return <PlainInput ref={ref} {...props} />;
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
                    ? (event: DateInputChange) => onChange(event as unknown as ChangeEvent<HTMLInputElement>)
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
            className={props.className}
            autoFocus={props.autoFocus}
            title={props.title}
            aria-label={props["aria-label"]}
            aria-labelledby={props["aria-labelledby"]}
            aria-describedby={props["aria-describedby"]}
            aria-invalid={props["aria-invalid"] as DateInputProps["aria-invalid"]}
            aria-required={props["aria-required"]}
        />
    );
});
Input.displayName = "Input";

"use client";

/**
 * How the DNS screen asks for and says a length of time: "1 week" and "6 hours" by
 * name, and the exact number of seconds one step further for the length no name
 * covers. The stored value is always seconds, as the router keeps it.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { TTL_PRESETS, ttlParts } from "@/lib/router/equipment/dns-units";

type Translate = ReturnType<typeof useTranslations>;

const CUSTOM = "custom";

/** `86400` as "1 day": the largest unit that holds it exactly. */
export function ttlText(seconds: number, t: Translate): string {
    const { unit, count } = ttlParts(seconds);
    return t(`ipServices.units.${unit}`, { count });
}

export function TtlField({
    id,
    label,
    hint,
    error,
    value,
    onChange
}: {
    id: string;
    label: string;
    hint?: string;
    error?: string;
    /** Seconds. */
    value: number;
    onChange: (seconds: number) => void;
}) {
    const t = useTranslations("router");
    const [custom, setCustom] = useState(!(TTL_PRESETS as readonly number[]).includes(value));
    const [typed, setTyped] = useState(String(value));
    const shown = custom ? CUSTOM : String(value);
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <Field id={id} label={label} hint={hint} error={custom ? undefined : error}>
                <ui.Select
                    id={id}
                    aria-label={label}
                    value={shown}
                    onValueChange={(next) => {
                        if (next === CUSTOM) {
                            setCustom(true);
                            setTyped(String(value));
                            return;
                        }
                        setCustom(false);
                        onChange(Number(next));
                    }}
                    options={[
                        ...TTL_PRESETS.map((seconds) => ({
                            value: String(seconds),
                            label: ttlText(seconds, t)
                        })),
                        { value: CUSTOM, label: t("ipServices.ttl.exact") }
                    ]}
                />
            </Field>
            {custom ? (
                <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 items-center gap-2">
                        <ui.Input
                            id={`${id}-seconds`}
                            className="w-32 tabular-nums"
                            inputMode="numeric"
                            aria-label={t("ipServices.ttl.seconds")}
                            aria-invalid={Boolean(error)}
                            value={typed}
                            onChange={(event) => {
                                const digits = event.target.value.replace(/\D/g, "");
                                setTyped(digits);
                                onChange(digits === "" ? 0 : Number(digits));
                            }}
                        />
                        <span className="text-sm text-muted-foreground">
                            {t("ipServices.ttl.seconds")}
                        </span>
                        {typed !== "" && !error ? (
                            <span className="min-w-0 truncate text-xs text-muted-foreground">
                                {`= ${ttlText(Number(typed), t)}`}
                            </span>
                        ) : null}
                    </div>
                    {error ? (
                        <p role="alert" className="text-xs text-danger">
                            {error}
                        </p>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

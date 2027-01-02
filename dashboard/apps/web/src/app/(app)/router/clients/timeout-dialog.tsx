"use client";

/**
 * How long to send a device away for: the usual lengths in one press, or a length of
 * the operator's own. The router counts the time, so it ends with Polaris off.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Client } from "@/lib/router/equipment/clients/merge";
import { timeoutSchema } from "@/lib/router/equipment/clients/shapes";

/** The lengths offered, in minutes. */
const USUAL = [1, 5, 10, 60, 1_440, 10_080] as const;
const UNITS = { minutes: 1, hours: 60, days: 1_440 } as const;
type Unit = keyof typeof UNITS;

export function TimeoutDialog({
    client,
    title,
    body,
    onConfirm,
    onClose
}: {
    client: Pick<Client, "mac" | "name" | "self">;
    /** For several devices at once, in place of the one device's own words. */
    title?: string;
    body?: string;
    onConfirm: (minutes: number) => void;
    onClose: () => void;
}) {
    const t = useTranslations("router");
    /** Null: a length of the operator's own. */
    const [usual, setUsual] = useState<number | null>(10);
    const [amount, setAmount] = useState("");
    const [unit, setUnit] = useState<Unit>("hours");
    const own = /^\d{1,6}$/.test(amount.trim()) ? Number(amount) * UNITS[unit] : Number.NaN;
    const parsed = timeoutSchema.safeParse(usual ?? own);

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent className="max-w-md">
                <ui.DialogHeader>
                    <ui.DialogTitle>
                        {title ?? t("devices.timeout.title", { name: client.name || client.mac })}
                    </ui.DialogTitle>
                    <ui.DialogDescription>{body ?? t("devices.timeout.body")}</ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (parsed.success) onConfirm(parsed.data);
                    }}
                >
                    <div
                        className="flex flex-wrap gap-1.5"
                        role="group"
                        aria-label={t("devices.timeout.length")}
                    >
                        {USUAL.map((minutes) => (
                            <ui.Button
                                key={minutes}
                                type="button"
                                size="sm"
                                variant="outline"
                                className={
                                    usual === minutes ? "border-primary bg-primary/10" : undefined
                                }
                                aria-pressed={usual === minutes}
                                onClick={() => setUsual(minutes)}
                            >
                                {t(`devices.timeout.usual.${minutes}`)}
                            </ui.Button>
                        ))}
                        <ui.Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className={usual === null ? "border-primary bg-primary/10" : undefined}
                            aria-pressed={usual === null}
                            onClick={() => setUsual(null)}
                        >
                            {t("devices.timeout.own")}
                        </ui.Button>
                    </div>
                    {usual === null ? (
                        <Field
                            id="timeout-amount"
                            label={`${t("devices.timeout.length")}${amount === "" ? " *" : ""}`}
                            error={
                                amount !== "" && !parsed.success ? t("devices.timeout.bad") : null
                            }
                        >
                            <div className="flex min-w-0 flex-wrap gap-2">
                                <ui.Input
                                    id="timeout-amount"
                                    className="w-28"
                                    inputMode="numeric"
                                    autoFocus
                                    maxLength={6}
                                    value={amount}
                                    onChange={(event) => setAmount(event.target.value)}
                                />
                                <ui.Select
                                    className="w-36"
                                    aria-label={t("devices.timeout.unit")}
                                    value={unit}
                                    onValueChange={(value) => setUnit(value as Unit)}
                                    options={(Object.keys(UNITS) as Unit[]).map((one) => ({
                                        value: one,
                                        label: t(`devices.timeout.units.${one}`)
                                    }))}
                                />
                            </div>
                        </Field>
                    ) : null}
                    {client.self ? (
                        <p role="alert" className="min-w-0 text-sm text-warning">
                            {t("devices.timeout.self")}
                        </p>
                    ) : null}
                    <ui.DialogFooter>
                        <ui.Button type="button" variant="ghost" onClick={onClose}>
                            {t("cancel")}
                        </ui.Button>
                        <ui.Button type="submit" variant="danger" aria-disabled={!parsed.success}>
                            {t("devices.timeout.confirm")}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

"use client";

/**
 * What one device may do on its own: how many tables it keeps open at once and
 * the largest discount it gives. An empty field is no limit. The server holds
 * both (`lib/orders.ts`, `lib/till.ts`); this dialog only edits them.
 */

import { TOUCH } from "./touch";
import { useState } from "react";
import { useHospitalityT } from "./i18n";
import type { DeviceLimits, DeviceView } from "../lib/devices";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, cn, settingType } from "@polaris/ui";

/** Most open tables a device limit may name; the server schema carries the same ceiling. */
export const MAX_OPEN_TABLES_LIMIT = 500;

/** "" is no limit, a whole number 1-500 is the limit, anything else is undefined (unreadable). */
export function readOpenTables(raw: string): number | null | undefined {
    const text = raw.trim();
    if (text === "") return null;
    if (!/^\d+$/.test(text)) return undefined;
    const value = Number(text);
    return value >= 1 && value <= MAX_OPEN_TABLES_LIMIT ? value : undefined;
}

/** "" is no limit, a percent 0-100 with up to two decimals ("12,5") is the limit in basis points, anything else is undefined. */
export function readDiscountPercent(raw: string): number | null | undefined {
    const text = raw.trim().replace(/\s*%$/, "");
    if (text === "") return null;
    if (!/^\d{1,3}([.,]\d{1,2})?$/.test(text)) return undefined;
    const bp = Math.round(Number(text.replace(",", ".")) * 100);
    return bp <= 10_000 ? bp : undefined;
}

const percentText = (bp: number | null) => (bp === null ? "" : String(bp / 100));

export function DeviceLimitsDialog(props: { device: DeviceView; onClose: () => void; onSave: (limits: DeviceLimits) => void }) {
    const t = useHospitalityT();
    const [tables, setTables] = useState(props.device.maxOpenTables === null ? "" : String(props.device.maxOpenTables));
    const [discount, setDiscount] = useState(percentText(props.device.maxDiscountBp));
    const maxOpenTables = readOpenTables(tables);
    const maxDiscountBp = readDiscountPercent(discount);
    const valid = maxOpenTables !== undefined && maxDiscountBp !== undefined;
    const changed = valid && (maxOpenTables !== props.device.maxOpenTables || maxDiscountBp !== props.device.maxDiscountBp);

    const save = () => {
        if (!changed) return;
        props.onSave({ maxOpenTables, maxDiscountBp });
    };

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="truncate" title={props.device.name}>
                        {t("devices.limits.title", { name: props.device.name })}
                    </DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <label className="flex min-w-0 flex-col gap-1.5">
                        <span className={cn(settingType.title)}>{t("devices.limits.openTables")}</span>
                        <Input
                            inputMode="numeric"
                            value={tables}
                            maxLength={4}
                            placeholder={t("devices.limits.none")}
                            aria-invalid={maxOpenTables === undefined}
                            onChange={(e) => setTables(e.target.value)}
                            onKeyDown={(e) => e.key === "Enter" && save()}
                        />
                        <span className={cn(settingType.small, maxOpenTables === undefined ? "text-danger-ink" : "text-muted-foreground")}>
                            {maxOpenTables === undefined ? t("devices.limits.openTablesInvalid", { max: MAX_OPEN_TABLES_LIMIT }) : t("devices.limits.openTablesHint")}
                        </span>
                    </label>
                    <label className="flex min-w-0 flex-col gap-1.5">
                        <span className={cn(settingType.title)}>{t("devices.limits.discount")}</span>
                        <Input
                            inputMode="decimal"
                            value={discount}
                            maxLength={7}
                            placeholder={t("devices.limits.none")}
                            aria-invalid={maxDiscountBp === undefined}
                            onChange={(e) => setDiscount(e.target.value)}
                            onKeyDown={(e) => e.key === "Enter" && save()}
                        />
                        <span className={cn(settingType.small, maxDiscountBp === undefined ? "text-danger-ink" : "text-muted-foreground")}>
                            {maxDiscountBp === undefined ? t("devices.limits.discountInvalid") : t("devices.limits.discountHint")}
                        </span>
                    </label>
                </div>
                <DialogFooter className="flex-wrap items-center gap-2">
                    <Button variant="ghost" className={TOUCH} onClick={props.onClose}>
                        {t("devices.cancel")}
                    </Button>
                    <Button aria-disabled={!changed} className={cn(TOUCH, changed ? undefined : "opacity-60")} onClick={save} data-primary-action>
                        {t("devices.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

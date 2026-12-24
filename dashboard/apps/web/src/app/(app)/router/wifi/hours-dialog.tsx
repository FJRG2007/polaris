"use client";

/**
 * A Wi-Fi network's weekly hours: the days and the times it can be used. The router
 * keeps the schedule on its own clock, so it holds with Polaris down. Saving applies
 * through the same path as every other change of the Wi-Fi table.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { Field } from "../router-field";
import { WEEK_DAYS } from "@/lib/router/equipment/firewall-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { wifiHoursSchema, type WifiHours } from "@/lib/router/equipment/networks";

const USUAL: WifiHours = { days: ["mon", "tue", "wed", "thu", "fri"], from: "08:00", to: "22:00" };

export function WifiHoursDialog({
    name,
    initial,
    busy,
    onSave,
    onClose
}: {
    name: string;
    initial: WifiHours | null;
    busy: boolean;
    /** Null removes the schedule: the network is usable all week. */
    onSave: (hours: WifiHours | null) => void;
    onClose: () => void;
}) {
    const t = useTranslations("router");
    const [days, setDays] = useState<WifiHours["days"]>(initial?.days ?? USUAL.days);
    const [from, setFrom] = useState(initial?.from ?? USUAL.from);
    const [to, setTo] = useState(initial?.to ?? USUAL.to);
    const parsed = wifiHoursSchema.safeParse({ days, from, to });
    const problem = parsed.success
        ? null
        : parsed.error.issues[0]?.message === "badDays"
          ? t("wifiPage.hours.badDays")
          : t("wifiPage.hours.badTime");

    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent>
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("wifiPage.hours.title", { name })}</ui.DialogTitle>
                    <ui.DialogDescription>{t("wifiPage.hours.body")}</ui.DialogDescription>
                </ui.DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <div
                        className="flex flex-wrap gap-1.5"
                        role="group"
                        aria-label={t("devices.access.days")}
                    >
                        {WEEK_DAYS.map((day) => {
                            const on = days.includes(day);
                            return (
                                <ui.Button
                                    key={day}
                                    size="sm"
                                    variant={on ? "secondary" : "outline"}
                                    aria-pressed={on}
                                    onClick={() =>
                                        setDays(
                                            WEEK_DAYS.filter((one) =>
                                                one === day ? !on : days.includes(one)
                                            )
                                        )
                                    }
                                >
                                    {t(`devices.access.dayNames.${day}`)}
                                </ui.Button>
                            );
                        })}
                    </div>
                    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                        <Field id="wifi-hours-from" label={t("devices.access.from")} error={problem}>
                            <ui.DateInput
                                id="wifi-hours-from"
                                mode="time"
                                value={from}
                                onValueChange={setFrom}
                                clearable={false}
                            />
                        </Field>
                        <Field id="wifi-hours-to" label={t("devices.access.to")}>
                            <ui.DateInput
                                id="wifi-hours-to"
                                mode="time"
                                value={to}
                                onValueChange={setTo}
                                clearable={false}
                            />
                        </Field>
                    </div>
                    <p className="text-xs text-muted-foreground">{t("wifiPage.hours.routerKeeps")}</p>
                </div>
                <ui.DialogFooter>
                    <ui.Button variant="ghost" onClick={onClose}>
                        {t("cancel")}
                    </ui.Button>
                    {initial ? (
                        <ui.Button
                            variant="outline"
                            aria-disabled={busy}
                            onClick={() => !busy && onSave(null)}
                        >
                            {t("wifiPage.hours.remove")}
                        </ui.Button>
                    ) : null}
                    <ui.Button
                        aria-disabled={busy || !parsed.success}
                        onClick={() => !busy && parsed.success && onSave(parsed.data)}
                    >
                        {t("wifiPage.hours.save")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

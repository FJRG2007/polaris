"use client";

/**
 * The devices of one network waiting for a decision, approved or refused: a list
 * with a row each, a checkbox to act on several at once, and the guess of what each
 * is drawn as a guess. Rows that look like a repeater say so, since one MAC there
 * is several devices.
 */

import * as ui from "@polaris/ui";
import { Check, X, Undo2 } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DeviceIcon, deviceKindText } from "@/app/(app)/router/clients/device-icon";
import type { DeviceRow } from "@/lib/router/equipment/access/service";

export type RowAction = "approve" | "deny" | "forget";

export function DeviceList({
    rows,
    actions,
    selected,
    onSelect,
    onAct,
    busy
}: {
    rows: readonly DeviceRow[];
    /** The one-press actions each row offers, first is the main one. */
    actions: readonly RowAction[];
    selected: ReadonlySet<string>;
    onSelect: (mac: string, on: boolean) => void;
    onAct: (macs: string[], action: RowAction) => void;
    busy: boolean;
}) {
    const t = useTranslations("router");
    const icons = { approve: Check, deny: X, forget: Undo2 } as const;
    return (
        <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
            {rows.map((row) => {
                const label = row.name || row.vendor || row.mac;
                return (
                    <li key={row.mac} className="flex min-w-0 flex-wrap items-center gap-3 px-3 py-2">
                        <ui.Checkbox
                            checked={selected.has(row.mac)}
                            onChange={(event) => onSelect(row.mac, event.target.checked)}
                            aria-label={t("access.selectDevice", { name: label })}
                        />
                        <DeviceIcon
                            guess={row}
                            title={t("access.guessTitle", { kind: deviceKindText(t, { device: row }) })}
                        />
                        <div className="flex min-w-0 flex-1 basis-48 flex-col">
                            <span className="truncate text-sm font-medium" title={label}>
                                {label}
                            </span>
                            <span className="truncate text-xs text-muted-foreground" title={row.mac}>
                                {[deviceKindText(t, { device: row }), row.ip, row.mac]
                                    .filter(Boolean)
                                    .join(" - ")}
                            </span>
                            <span className="flex flex-wrap gap-1 pt-0.5">
                                {row.behind > 0 ? (
                                    <ui.Badge title={t("access.repeaterTitle")}>
                                        {t("access.behindRepeater", { count: row.behind })}
                                    </ui.Badge>
                                ) : null}
                                {row.randomMac ? (
                                    <ui.Badge title={t("access.randomTitle")}>
                                        {t("access.randomMac")}
                                    </ui.Badge>
                                ) : null}
                                {!row.online ? <ui.Badge>{t("access.offline")}</ui.Badge> : null}
                            </span>
                        </div>
                        <div className="flex shrink-0 flex-wrap gap-1.5">
                            {actions.map((action, index) => {
                                const Icon = icons[action];
                                return (
                                    <ui.Button
                                        key={action}
                                        size="sm"
                                        variant={index === 0 ? "secondary" : "ghost"}
                                        disabled={busy}
                                        onClick={() => onAct([row.mac], action)}
                                    >
                                        <Icon aria-hidden="true" />
                                        {t(`access.actions.${action}`)}
                                    </ui.Button>
                                );
                            })}
                        </div>
                    </li>
                );
            })}
        </ul>
    );
}

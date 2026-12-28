"use client";

/** One movement as every list draws it: day, concept, who and where, and its signed amount. */

import { Amount } from "./parts";
import { Flag } from "lucide-react";
import { Badge, cn, removingRow } from "@polaris/ui";
import { useFinanceT } from "./i18n";
import type { ReactNode } from "react";
import { hostUi } from "@polaris/app-host/client";
import type { MovementView } from "../model/views";

export function movementDirection(movement: Pick<MovementView, "type" | "transferDirection">): "in" | "out" | "neutral" {
    if (movement.type === "income" || movement.transferDirection === "in") return "in";
    if (movement.type === "expense" || movement.transferDirection === "out") return "out";
    return "neutral";
}

export function MovementRow({ movement, actions, leading, onOpen, leaving = false }: { movement: MovementView; actions?: ReactNode; leading?: ReactNode; onOpen?: () => void; leaving?: boolean }) {
    const t = useFinanceT();
    const format = hostUi.displayFormat.useDisplayFormat();
    // Who it was with: the contact, else the merchant the line names when it reads differently from the concept.
    const who = movement.contactName || (movement.merchant && movement.merchant.toLowerCase() !== movement.concept.toLowerCase() ? movement.merchant : movement.counterparty);
    return (
        <li inert={leaving || undefined} className={cn("flex min-w-0 items-center gap-3 px-3 py-2.5", leaving && removingRow)}>
            {leading}
            <span className="w-20 shrink-0 text-xs tabular-nums text-muted-foreground">{format.date(`${movement.date}T12:00:00Z`)}</span>
            <div className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-2">
                    {onOpen ? (
                        <button type="button" className="min-w-0 truncate text-start text-sm font-medium hover:underline" title={movement.concept} onClick={onOpen}>
                            {movement.concept}
                        </button>
                    ) : (
                        <span className="min-w-0 truncate text-sm font-medium" title={movement.concept}>{movement.concept}</span>
                    )}
                    {movement.refunded ? <Badge variant="warning">{movement.refundOf ? t("movements.refund") : t("movements.refunded")}</Badge> : null}
                    {movement.transferGroup ? <Badge>{t("movements.pairedTransfer")}</Badge> : null}
                    {movement.flagged ? (
                        <span className="shrink-0 text-amber-600 dark:text-amber-400" title={movement.flagNote || t("flag.flagged")}>
                            <Flag className="size-3.5" aria-label={t("flag.flagged")} />
                        </span>
                    ) : null}
                    {movement.splitParts > 0 || movement.splitOf ? <Badge variant="neutral">{t("split.badge")}</Badge> : null}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                    {[who, movement.categoryName || t("movements.uncategorized"), movement.accountName].filter(Boolean).join(" - ")}
                </span>
            </div>
            <Amount cents={movement.amountCents} currency={movement.currency} direction={movementDirection(movement)} className={movement.refunded ? "line-through opacity-70" : undefined} />
            {actions}
        </li>
    );
}

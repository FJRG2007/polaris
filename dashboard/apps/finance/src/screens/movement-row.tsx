"use client";

/** One movement as every list draws it: day, concept, who and where, and its signed amount. */

import { Amount } from "./parts";
import { useFinanceT } from "./i18n";
import type { ReactNode } from "react";
import { hostUi } from "@polaris/app-host/client";
import type { MovementView } from "../model/views";

export function movementDirection(movement: Pick<MovementView, "type" | "transferDirection">): "in" | "out" | "neutral" {
    if (movement.type === "income" || movement.transferDirection === "in") return "in";
    if (movement.type === "expense" || movement.transferDirection === "out") return "out";
    return "neutral";
}

export function MovementRow({ movement, actions }: { movement: MovementView; actions?: ReactNode }) {
    const t = useFinanceT();
    const format = hostUi.displayFormat.useDisplayFormat();
    const who = movement.contactName || movement.counterparty;
    return (
        <li className="flex min-w-0 items-center gap-3 px-3 py-2.5">
            <span className="w-20 shrink-0 text-xs tabular-nums text-muted-foreground">{format.date(`${movement.date}T12:00:00Z`)}</span>
            <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium" title={movement.concept}>{movement.concept}</span>
                <span className="truncate text-xs text-muted-foreground">
                    {[who, movement.categoryName || t("movements.uncategorized"), movement.accountName].filter(Boolean).join(" - ")}
                </span>
            </div>
            <Amount cents={movement.amountCents} currency={movement.currency} direction={movementDirection(movement)} />
            {actions}
        </li>
    );
}

"use client";

/**
 * The band that says what kind of order a ticket is: its colour, its icon and
 * its word together (model/order-type), so it reads from across a kitchen and
 * never by colour alone.
 */

import { Bike, ShoppingBag, UtensilsCrossed } from "lucide-react";
import { cn } from "@polaris/ui";
import { useHospitalityT } from "./i18n";
import { ORDER_TYPE_STYLE, type OrderType, type OrderTypeIcon } from "../model/order-type";

const ICONS: Record<OrderTypeIcon, typeof Bike> = { utensils: UtensilsCrossed, bag: ShoppingBag, bike: Bike };

export function OrderTypeBand(props: { type: OrderType; large?: boolean; className?: string }) {
    const t = useHospitalityT();
    const style = ORDER_TYPE_STYLE[props.type];
    const Icon = ICONS[style.icon];
    return (
        <div
            data-order-type={props.type}
            className={cn("flex min-w-0 shrink-0 items-center gap-2 px-3 py-1 font-bold uppercase tracking-wide", style.band, props.large ? "text-base 2xl:text-2xl" : "text-sm 2xl:text-xl", props.className)}
        >
            <Icon className="size-4 shrink-0 2xl:size-6" aria-hidden />
            <span className="min-w-0 truncate">{t(style.label)}</span>
        </div>
    );
}

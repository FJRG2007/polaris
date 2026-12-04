"use client";

/**
 * The pieces a delivery shows wherever its check is: the strip under the
 * check's header (where, when, how it is paid, what is missing for the
 * minimum or for free delivery) and the same address and time on a kitchen
 * ticket, so the cook packs for the road and cooks for the time asked.
 */

import { Bike, Clock, MapPin, Pencil } from "lucide-react";
import { Button, cn } from "@polaris/ui";
import { TOUCH } from "./touch";
import { useHospitalityFormat } from "./format";
import { useHospitalityT } from "./i18n";
import type { DeliveryBrief } from "../lib/delivery";
import type { DeliveryDetails } from "../model/delivery-schemas";
import type { DeliveryPayment } from "../model/delivery";

/** A taken delivery's details, as the form edits them. */
export function detailsOf(brief: DeliveryBrief, label: string): DeliveryDetails {
    return {
        name: brief.name || label,
        phone: brief.phone,
        ...brief.parts,
        notes: brief.notes,
        wantedAt: brief.wantedAt,
        payment: brief.payment,
        changeFor: brief.changeFor
    };
}

/** "21:30" or "As soon as possible", on the reader's clock. */
export function useWantedText(): (wantedAt: string | null) => string {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    return (wantedAt) => (wantedAt ? format.time(wantedAt) : t("delivery.asap"));
}

export function DeliveryStrip(props: {
    address: string;
    wantedAt: string | null;
    payment?: DeliveryPayment;
    /** Cents missing for the minimum order, and for free delivery; 0 for none. */
    missing?: number;
    toFree?: number;
    money?: (cents: number) => string;
    onEdit?: () => void;
    /** Larger type, for a kitchen screen read from a distance. */
    large?: boolean;
}) {
    const t = useHospitalityT();
    const wanted = useWantedText();
    return (
        <div data-delivery className={cn("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-sky-500/10 px-3 py-1.5 text-sm", props.large && "2xl:text-xl")}>
            <span className="flex shrink-0 items-center gap-1 font-bold uppercase">
                <Bike className="size-4" aria-hidden /> {t("delivery.ticket.banner")}
            </span>
            <span className="flex shrink-0 items-center gap-1 font-semibold tabular-nums">
                <Clock className="size-4" aria-hidden /> {wanted(props.wantedAt)}
            </span>
            {props.address ? (
                <span className="flex min-w-0 flex-[1_1_16rem] items-center gap-1" title={props.address}>
                    <MapPin className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{props.address}</span>
                </span>
            ) : null}
            {props.payment ? <span className="shrink-0 text-muted-foreground">{t(`delivery.payments.${props.payment}`)}</span> : null}
            {props.money && props.missing ? (
                <span className="shrink-0 font-medium text-amber-800 dark:text-amber-300" role="status">{t("delivery.check.minimum", { amount: props.money(props.missing) })}</span>
            ) : props.money && props.toFree ? (
                <span className="shrink-0 text-muted-foreground">{t("delivery.check.toFree", { amount: props.money(props.toFree) })}</span>
            ) : null}
            {props.onEdit ? (
                <Button className={cn(TOUCH, "ms-auto")} size="sm" variant="outline" onClick={props.onEdit}>
                    <Pencil aria-hidden /> {t("delivery.board.edit")}
                </Button>
            ) : null}
        </div>
    );
}

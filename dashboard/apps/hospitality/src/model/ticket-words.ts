/**
 * The words every paper is printed with, from the reader's translator: the
 * server prints with them, and the ticket template preview draws with the
 * same ones, so the preview reads as the paper will. Pure.
 */

import type { Translator } from "@polaris/core";
import type { HospitalityKey } from "../../messages";
import type { TicketWords } from "./order-tickets";
import { methodLabel, type Tender } from "./tenders";

type HospitalityTranslator = Translator<HospitalityKey>;

export function ticketWords(t: HospitalityTranslator, tenders: readonly Tender[] = []): TicketWords {
    return {
        receiptTitle: t("print.order.receiptTitle"),
        billTitle: t("print.order.billTitle"),
        ticket: t("print.order.ticket"),
        date: t("print.refund.date"),
        table: t("print.order.table"),
        covers: t("print.order.covers"),
        waiter: t("print.order.waiter"),
        note: t("print.order.note"),
        paidSoFar: t("print.order.paidSoFar"),
        due: t("print.order.due"),
        discount: t("print.order.discount"),
        rounding: t("print.order.rounding"),
        surcharge: t("order.surcharge"),
        service: t("order.service"),
        allergy: (list) => t("allergy.ticket", { list }),
        tax: (rate) => t("print.order.tax", { rate }),
        method: (method) => methodLabel(method, tenders, t),
        tipLine: (rate) => t("pay.tipLine", { rate }),
        tipSuggested: t("pay.tipSuggested"),
        course: (course) => (course >= 0 && course <= 3 ? t(`order.courses.${course}` as never) : String(course)),
        seat: (seat) => t("seats.seat", { seat }),
        remake: t("remake.ticket"),
        inSet: (name) => t("setMenu.ticket", { name }),
        without: (name) => t("extras.without", { name }),
        pickup: t("print.order.pickup"),
        takeaway: t("print.order.takeaway"),
        delivery: t("delivery.ticket.banner"),
        orderType: (type) => t(`print.order.types.${type}`),
        customer: t("delivery.ticket.customer"),
        phone: t("delivery.ticket.phone"),
        address: t("delivery.ticket.address"),
        wanted: t("delivery.ticket.wanted"),
        deliveryNote: t("delivery.ticket.notes")
    };
}

export function ticketLabels(t: HospitalityTranslator) {
    return {
        subtotal: t("print.labels.subtotal"),
        total: t("print.order.total"),
        tip: t("print.labels.tip"),
        change: t("print.labels.change"),
        voided: t("print.labels.voided"),
        taxBase: (rate: string, base: string) => t("print.labels.taxBase", { rate, base })
    };
}

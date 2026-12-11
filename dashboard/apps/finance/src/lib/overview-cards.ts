/**
 * Finance's card for the Polaris Home (`provides.overviewCards: ["money"]`):
 * the books the reader has open - balance, this month in and out, prices that
 * need a look - and each linked venue's sales and food cost this month. Read
 * inside the reader's request, with the same checks the screens make; a reader
 * without Finance gets nothing.
 *
 * Server-only.
 */

import { financeT } from "./i18n";
import { readPrices } from "./prices";
import { requireActor } from "./access";
import { host } from "@polaris/app-host";
import { readOverview } from "./movements";
import { formatCents } from "../model/money";
import type { AppHostTypes } from "@polaris/app-host";
import { listVenueLinks, readVenueMetrics } from "./venues";

type AppWidgetView = AppHostTypes["AppWidgetView"];
type AppWidgetItem = AppWidgetView["items"][number];

const BOOKS = "books";

export async function describe(): Promise<{ label: string; hint: string }> {
    const t = await financeT();
    return { label: t("widget.label"), hint: t("widget.hint") };
}

export async function targets(): Promise<{ id: string; label: string }[]> {
    const t = await financeT();
    return [{ id: BOOKS, label: t("widget.books") }];
}

export async function read(): Promise<AppWidgetView> {
    const [t, actor, locale] = await Promise.all([financeT(), requireActor("finance.view"), host.i18nRequest.getLocale()]);
    const money = (value: number, currency: string) => formatCents(value, currency, locale);
    const [overview, prices, links] = await Promise.all([readOverview(actor), readPrices(actor, { view: "attention", search: "" }), listVenueLinks(actor)]);
    const month = new Date().toISOString().slice(0, 7);
    const balance = overview.balances[0];
    const flow = overview.month[0];
    const books: AppWidgetItem = {
        id: BOOKS,
        title: overview.orgName ?? t("widget.books"),
        readings: [
            ...(balance ? [{ label: t("widget.balance"), value: money(balance.cents, balance.currency), tone: balance.cents < 0 ? ("bad" as const) : undefined }] : []),
            ...(flow
                ? [
                      { label: t("widget.in"), value: money(flow.incomeCents, flow.currency) },
                      { label: t("widget.out"), value: money(flow.expenseCents, flow.currency), tone: flow.expenseCents > flow.incomeCents ? ("warn" as const) : undefined }
                  ]
                : []),
            ...(prices.alerts + prices.reviews > 0 ? [{ label: t("widget.prices"), value: String(prices.alerts + prices.reviews), tone: prices.alerts > 0 ? ("warn" as const) : undefined }] : [])
        ],
        controls: [],
        href: "/finance"
    };
    const venues = await Promise.all(
        links.slice(0, 4).map(async (link): Promise<AppWidgetItem> => {
            const view = await readVenueMetrics(actor, link.id, month, month);
            return {
                id: `venue:${link.id}`,
                title: link.venueName,
                subtitle: t("widget.thisMonth"),
                readings: [
                    { label: t("venues.sales"), value: money(view.metrics.salesCents, link.currency) },
                    { label: t("venues.foodCost"), value: view.metrics.foodCostBps === null ? "-" : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(view.metrics.foodCostBps / 10_000) }
                ],
                controls: [],
                href: "/finance/venues"
            };
        })
    );
    return { items: [books, ...venues] };
}

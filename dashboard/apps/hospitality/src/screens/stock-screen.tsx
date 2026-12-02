"use client";

/**
 * The Stock tab, the manager's: what is in stock and what it is worth, what
 * each dish costs to make, counts, suppliers and their orders, every movement,
 * and the stock reports. One section at a time, chosen at the top and
 * remembered on this device; every list is searched on the server.
 */

import { useState } from "react";
import { Button, cn } from "@polaris/ui";
import { TOUCH } from "./touch";
import { readCache, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { ItemsSection } from "./stock-items";
import { RecipesSection } from "./stock-recipes";
import { CountsSection } from "./stock-counts";
import { PurchasesSection, SuppliersSection } from "./stock-purchasing";
import { MovementsSection, StockReportSection } from "./stock-ledger";

export const STOCK_SECTIONS = ["items", "recipes", "counts", "orders", "suppliers", "movements", "report"] as const;
export type StockSection = (typeof STOCK_SECTIONS)[number];

export function StockScreen() {
    const t = useHospitalityT();
    const [section, setSection] = useState<StockSection>(() => {
        const saved = readCache<string>("stock:section");
        return STOCK_SECTIONS.find((s) => s === saved) ?? "items";
    });
    const pick = (next: StockSection) => {
        setSection(next);
        writeCache("stock:section", next);
    };
    const venueId = chosenVenue();
    return (
        <div className="mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-4 p-4 sm:p-6">
            <div className="flex min-w-0 max-w-full gap-1 self-start overflow-x-auto overscroll-x-contain rounded-lg bg-muted/60 p-1" role="tablist" aria-label={t("stock.sections")}>
                {STOCK_SECTIONS.map((s) => (
                    <Button
                        key={s}
                        role="tab"
                        aria-selected={section === s}
                        variant="ghost"
                        className={cn(TOUCH, "shrink-0", section === s && "bg-background text-foreground shadow-sm hover:bg-background")}
                        onClick={() => pick(s)}
                    >
                        {t(`stock.section.${s}`)}
                    </Button>
                ))}
            </div>
            {section === "items" ? <ItemsSection venueId={venueId} />
                : section === "recipes" ? <RecipesSection venueId={venueId} />
                : section === "counts" ? <CountsSection venueId={venueId} />
                : section === "orders" ? <PurchasesSection venueId={venueId} />
                : section === "suppliers" ? <SuppliersSection />
                : section === "movements" ? <MovementsSection venueId={venueId} />
                : <StockReportSection venueId={venueId} />}
        </div>
    );
}

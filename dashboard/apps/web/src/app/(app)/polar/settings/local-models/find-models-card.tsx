"use client";

/**
 * The way from Installed models to finding more: the Model marketplace,
 * narrowed to what runs on this person's places - their computers, and the
 * deployment's servers for whoever may install there. Installed models only
 * manages what is already there.
 */

import Link from "next/link";
import { Search } from "lucide-react";
import type { Filters } from "@/components/polar/model-market-filters";
import { marketplaceHref } from "@/lib/marketplace/address";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, cn, settingType } from "@polaris/ui";

export function FindModelsCard({ runsOn }: { runsOn: Filters["runsOn"] }) {
    const t = useTranslations("polar");
    return (
        <Card>
            <CardBody className="flex min-w-0 flex-wrap items-center gap-3">
                <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1">
                    <p className={cn(settingType.body, "font-medium")}>
                        {t("localModels.studio.find.title")}
                    </p>
                    <p className={settingType.hint}>{t("localModels.studio.find.hint")}</p>
                </div>
                <Button asChild size="sm" variant="outline">
                    <Link href={marketplaceHref({ runsOn })}>
                        <Search className="size-4" aria-hidden />
                        {t("localModels.studio.find.open")}
                    </Link>
                </Button>
            </CardBody>
        </Card>
    );
}

"use client";

/**
 * What a Spanish venue reads when it cannot issue a receipt yet
 * (model/business-data): what is missing, and for a manager the button to the
 * page where it is filled in.
 */

import Link from "next/link";
import { TOUCH } from "./touch";
import { useHospitalityT } from "./i18n";
import { Button, cn } from "@polaris/ui";
import { settingsHref } from "../model/settings-sections";

export function BusinessDataNotice(props: { manager: boolean; className?: string }) {
    const t = useHospitalityT();
    return (
        <div role="alert" className={cn("flex min-w-0 flex-wrap items-center gap-3 rounded-lg border border-border bg-background p-3", props.className)}>
            <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1">
                <p className="text-sm font-semibold">{t("businessData.title")}</p>
                <p className="text-sm text-muted-foreground">{props.manager ? t("businessData.body") : t("businessData.askManager")}</p>
            </div>
            {props.manager ? (
                <Button asChild className={TOUCH}>
                    <Link href={settingsHref("invoicing")}>{t("businessData.open")}</Link>
                </Button>
            ) : null}
        </div>
    );
}

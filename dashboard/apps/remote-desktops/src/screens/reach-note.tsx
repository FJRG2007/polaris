"use client";

/**
 * Why this Polaris does not reach a computer, in one sentence, with the button
 * that fixes it: choose a network for it, edit the computer, or open the
 * network that failed. Each button is offered only to whoever may use it; the
 * rest are told who can (model/reach.ts `reachFix`).
 */

import Link from "next/link";
import { useRemoteT } from "./i18n";
import { Button } from "@polaris/ui";
import { reachFix, type ReachState } from "../model/reach";

export function ReachNote({
    reach,
    host,
    port,
    canEditComputer,
    onChoosePath,
    onEditComputer,
    onCheck,
    checking
}: {
    reach: ReachState;
    host: string;
    port: number;
    canEditComputer: boolean;
    onChoosePath?: () => void;
    onEditComputer?: () => void;
    onCheck?: () => void;
    checking?: boolean;
}) {
    const t = useRemoteT();
    if (reach === "reachable") return <p className="text-sm text-muted-foreground">{t("reach.reachable")}</p>;
    const fix = reachFix(reach);
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <p className="text-sm">{t(`reach.${reach}`, { host, port })}</p>
            <div className="flex flex-wrap gap-2">
                {fix === "choosePath" && onChoosePath ? <Button size="sm" onClick={onChoosePath}>{t("actions.choosePath")}</Button> : null}
                {fix === "editComputer" && canEditComputer && onEditComputer ? (
                    <Button size="sm" onClick={onEditComputer}>
                        {t("actions.editComputer")}
                    </Button>
                ) : null}
                {fix === "editPath" ? (
                    <Button asChild size="sm">
                        <Link href="/remote-desktops/networks">{t("actions.editPath")}</Link>
                    </Button>
                ) : null}
                {onCheck ? (
                    <Button size="sm" variant="outline" onClick={onCheck} disabled={checking}>
                        {checking ? t("reach.checking") : t("actions.check")}
                    </Button>
                ) : null}
            </div>
            {fix === "editComputer" && !canEditComputer ? <p className="text-xs text-muted-foreground">{t("reach.askAdmin")}</p> : null}
        </div>
    );
}

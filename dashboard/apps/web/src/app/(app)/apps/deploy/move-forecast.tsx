"use client";

/**
 * What a move to the server just picked would be like, before anybody presses: whether it
 * is noticed, the records to change by hand, or why it cannot be done.
 */

import { Skeleton } from "@polaris/ui";
import { useEffect, useState } from "react";
import { moveForecastAction } from "./server-move-actions";
import type { MoveForecast } from "@/lib/server-moves/plan";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function MoveForecastNote({
    kind,
    id,
    serverId,
    to
}: {
    kind: "service" | "database";
    id: string;
    serverId: string;
    to: string;
}) {
    const t = useTranslations("deployService");
    // `undefined` while it is being found out, null when it could not be.
    const [seen, setSeen] = useState<MoveForecast | null | undefined>(undefined);
    useEffect(() => {
        let gone = false;
        setSeen(undefined);
        void moveForecastAction(kind, id, serverId)
            .catch(() => null)
            .then((said) => {
                if (!gone) setSeen(said);
            });
        return () => {
            gone = true;
        };
    }, [kind, id, serverId]);

    if (seen === null) return null;
    if (seen === undefined) return <Skeleton className="h-5 w-3/4" />;
    if ("refused" in seen)
        return (
            <p role="status" className="break-words text-sm text-warning">
                {t(`server.move.problem.${seen.refused}`, {
                    detail: seen.detail ?? "-",
                    needed: "-",
                    free: "-"
                })}
            </p>
        );
    const said = kind === "database" && seen.cut === "waits" ? "connections" : seen.cut;
    const names = seen.manual.map((name) => name.hostname).join(", ");
    return (
        <div role="status" className="flex min-w-0 flex-col gap-1 text-sm">
            <p className="break-words">{t(`server.move.ahead.${said}`, { to })}</p>
            {names ? (
                <p className="break-words text-muted-foreground">
                    {t("server.move.ahead.records", { names })}
                </p>
            ) : null}
            {seen.replaced.length > 0 ? (
                <p className="break-words text-muted-foreground">
                    {t("server.move.ahead.replaced", { names: seen.replaced.join(", ") })}
                </p>
            ) : null}
        </div>
    );
}

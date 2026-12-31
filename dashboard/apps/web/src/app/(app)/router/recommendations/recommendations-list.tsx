"use client";

/**
 * What Polaris suggests fixing on the routers, most severe first: what is wrong,
 * a button that does it (after saying what will change) or how to do it, and
 * putting it off. `routerId` narrows it to one device.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { RefreshCw } from "lucide-react";
import { ReadFailure } from "../read-failure";
import { routerPath } from "../equipment/sections";
import { useEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { bySeverity, type Recommendation, type Severity } from "@/lib/router/recommendations/types";

const BADGE: Record<Severity, "danger" | "primary" | undefined> = {
    high: "danger",
    medium: "primary",
    low: undefined
};

interface Row {
    readonly routerId: string;
    readonly routerName: string;
    readonly item: Recommendation;
    readonly dismissed: boolean;
}

function placeHref(routerId: string, place: NonNullable<Recommendation["place"]>): string {
    if (place === "connectivity") return "/router/connectivity";
    if (place === "filter") return "/router/filter";
    return routerPath(routerId, place);
}

export function RecommendationsList({ routerId }: { routerId?: string }) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const read = useVpnRead(
        "router:recommendations",
        actions.listRecommendationsAction,
        t("errors.generic")
    );
    const [busy, setBusy] = useState<string | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const [showDismissed, setShowDismissed] = useState(false);
    const asked = useRef(new Set<string>());

    const routers = (read.data?.routers ?? []).filter(
        (one) => routerId === undefined || one.routerId === routerId
    );
    const unscanned = routers.filter((one) => one.scannedAt === null);
    const unscannedKey = unscanned.map((one) => one.routerId).join(",");
    const { set } = read;
    // A router added a moment ago is looked at now, not at the next pass.
    useEffect(() => {
        for (const id of unscannedKey.split(",").filter(Boolean)) {
            if (asked.current.has(id)) continue;
            asked.current.add(id);
            void actions
                .rescanAction({ routerId: id })
                .then((answer) => {
                    if (answer.error === undefined) set({ routers: answer.routers });
                })
                .catch(() => undefined);
        }
    }, [unscannedKey, set]);

    const rows = (dismissed: boolean): Row[] =>
        bySeverity(
            routers.flatMap((one) =>
                (dismissed ? one.dismissed : one.items).map((item) => ({
                    routerId: one.routerId,
                    routerName: one.routerName,
                    item,
                    dismissed
                }))
            ),
            (row) => row.item.severity
        );
    const open = rows(false);
    const hidden = rows(true);

    async function run(key: string, work: () => Promise<{ error?: string }>) {
        if (busy) return;
        setBusy(key);
        setFailure(null);
        const answer = await work().catch(() => ({ error: t("errors.generic") }));
        setBusy(null);
        if (answer.error !== undefined) setFailure(answer.error);
    }

    async function fix(row: Row) {
        const code = row.item.code;
        const yes = await confirm({
            title: t(`recommendations.items.${code}.title`),
            description: t(`recommendations.items.${code}.change`, {
                ...row.item.values,
                names: row.item.names.join(", ")
            }),
            confirmLabel: t("recommendations.fix"),
            danger: true
        });
        if (!yes) return;
        await run(`${row.routerId}:${row.item.id}`, async () => {
            const answer = await actions.fixRecommendationAction({
                routerId: row.routerId,
                code
            });
            if (answer.error === undefined) set({ routers: answer.routers });
            return answer;
        });
    }

    async function putOff(row: Row, days: 0 | 7 | 30 | null) {
        await run(`${row.routerId}:${row.item.id}`, async () => {
            const answer = await actions.dismissRecommendationAction({
                routerId: row.routerId,
                id: row.item.id,
                days
            });
            if (answer.error === undefined) read.reload();
            return answer;
        });
    }

    async function checkNow() {
        await run("check", async () => {
            for (const one of routers) {
                const answer = await actions.rescanAction({ routerId: one.routerId });
                if (answer.error !== undefined) return answer;
                set({ routers: answer.routers });
            }
            return {};
        });
    }

    if (read.data && routers.length === 0) return null;

    const render = (row: Row) => {
        const { item } = row;
        const key = `${row.routerId}:${item.id}`;
        const values = { ...item.values, names: item.names.join(", ") };
        return (
            <li key={key} className="flex min-w-0 flex-col gap-2 p-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <ui.Badge variant={BADGE[item.severity]}>
                        {t(`recommendations.severity.${item.severity}`)}
                    </ui.Badge>
                    <span className="min-w-0 text-sm font-medium">
                        {t(`recommendations.items.${item.code}.title`)}
                    </span>
                    {routerId === undefined ? (
                        <span
                            className="min-w-0 truncate text-xs text-muted-foreground"
                            title={row.routerName}
                        >
                            {row.routerName}
                        </span>
                    ) : null}
                </div>
                <p className="min-w-0 break-words text-sm text-muted-foreground">
                    {t(`recommendations.items.${item.code}.why`, values)}
                </p>
                {item.fixable ? null : (
                    <p className="min-w-0 break-words text-sm">
                        {t(`recommendations.items.${item.code}.how`, values)}
                    </p>
                )}
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {item.fixable && !row.dismissed ? (
                        <ui.Button
                            size="sm"
                            aria-disabled={busy !== null}
                            onClick={() => void fix(row)}
                        >
                            {busy === key ? t("recommendations.working") : t("recommendations.fix")}
                        </ui.Button>
                    ) : null}
                    {item.place ? (
                        <ui.Button asChild size="sm" variant="outline">
                            <Link href={placeHref(row.routerId, item.place)}>
                                {t("recommendations.open")}
                            </Link>
                        </ui.Button>
                    ) : null}
                    <div className="ms-auto flex min-w-0 flex-wrap gap-2">
                        {row.dismissed ? (
                            <ui.Button
                                size="sm"
                                variant="ghost"
                                aria-disabled={busy !== null}
                                onClick={() => void putOff(row, 0)}
                            >
                                {t("recommendations.restore")}
                            </ui.Button>
                        ) : (
                            ([7, 30, null] as const).map((days) => (
                                <ui.Button
                                    key={days ?? "never"}
                                    size="sm"
                                    variant="ghost"
                                    aria-disabled={busy !== null}
                                    onClick={() => void putOff(row, days)}
                                >
                                    {days === null
                                        ? t("recommendations.dismiss")
                                        : t("recommendations.snooze", { days })}
                                </ui.Button>
                            ))
                        )}
                    </div>
                </div>
            </li>
        );
    };

    const list = (items: Row[]) => (
        <ul className="min-w-0 divide-y divide-border rounded-md border border-border bg-card">
            {items.map(render)}
        </ul>
    );

    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h2 className="min-w-0 text-sm font-medium">{t("recommendations.title")}</h2>
                <ui.Button
                    size="sm"
                    variant="ghost"
                    className="ms-auto"
                    aria-disabled={busy !== null || read.data === null}
                    onClick={() => void checkNow()}
                >
                    <RefreshCw
                        className={ui.cn("size-4", busy === "check" && "animate-spin")}
                        aria-hidden
                    />
                    {t("recommendations.checkNow")}
                </ui.Button>
            </div>
            <ReadFailure error={read.error ?? failure} onRetry={read.reload} />
            {read.data === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-20 w-full" />
                )
            ) : (
                <>
                    {open.length > 0 ? (
                        list(open)
                    ) : (
                        <p className="text-sm text-muted-foreground">
                            {unscanned.length > 0
                                ? t("recommendations.checking")
                                : t("recommendations.none")}
                        </p>
                    )}
                    {hidden.length > 0 ? (
                        <>
                            <ui.Button
                                size="sm"
                                variant="ghost"
                                className="self-start"
                                aria-expanded={showDismissed}
                                onClick={() => setShowDismissed(!showDismissed)}
                            >
                                {t("recommendations.dismissed", { count: hidden.length })}
                            </ui.Button>
                            {showDismissed ? list(hidden) : null}
                        </>
                    ) : null}
                </>
            )}
            {confirmElement}
        </section>
    );
}

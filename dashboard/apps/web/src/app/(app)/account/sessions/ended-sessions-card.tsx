"use client";

/**
 * Sessions that are no longer signed in: where each came from, how it got in,
 * how it ended and how much it did. A row opens what it did, so somebody who got
 * in, acted and signed out is still there to be looked at.
 */

import Link from "next/link";
import { useState } from "react";
import { History } from "lucide-react";
import { sessionName } from "@polaris/core";
import { signInText } from "@/lib/sign-in-words";
import { useSessionDetail } from "@/components/session-detail";
import { useDisplayFormat } from "@/components/display-format";
import { useLiveResource } from "@/components/use-live-resource";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import type { EndedSessionPage, EndedSessionView } from "@/lib/session-history";
import { Badge, Button, Card, CardBody, cn, settingType, Skeleton } from "@polaris/ui";

const ENDPOINT = "/api/account/sessions/ended";

/** The ends worth a second look: Polaris stopped the session, or refused it. */
const ALARMING: ReadonlySet<string> = new Set([
    "compromised",
    "blocked",
    "banned",
    "lockdown",
    "denied",
    "newDevice"
]);

function countryName(code: string, locale: string): string {
    try {
        return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
    } catch {
        return code;
    }
}

export function EndedSessionsCard({ days }: { days: number }) {
    const t = useTranslations("accountSecurity");
    const [older, setOlder] = useState<EndedSessionView[]>([]);
    const [cursor, setCursor] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const { data, loading, error, stale } = useLiveResource<EndedSessionPage>({
        url: ENDPOINT,
        cacheKey: "account.sessions.ended",
        intervalMs: 60_000,
        paused: older.length > 0,
        select: (body) => {
            const page = body as Partial<EndedSessionPage>;
            return {
                items: Array.isArray(page.items) ? page.items : [],
                next: typeof page.next === "string" ? page.next : null
            };
        }
    });
    const next = older.length > 0 ? cursor : (data?.next ?? null);
    const items = [...(data?.items ?? []), ...older];

    async function loadOlder() {
        if (!next || busy) return;
        setBusy(true);
        setFailed(false);
        try {
            const response = await fetch(`${ENDPOINT}?cursor=${encodeURIComponent(next)}`, {
                cache: "no-store"
            });
            if (!response.ok) throw new Error(String(response.status));
            const body = (await response.json()) as EndedSessionPage;
            setOlder((held) => [...held, ...body.items]);
            setCursor(body.next);
        } catch {
            setFailed(true);
        } finally {
            setBusy(false);
        }
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div>
                    <h2 className="text-sm font-semibold">{t("sessions.ended.title")}</h2>
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("sessions.ended.intro", { days })}
                    </p>
                </div>
                {stale ? <p className={cn(settingType.body, "text-warning")}>{stale}</p> : null}
                {loading ? (
                    <div className="flex flex-col gap-2" aria-busy="true">
                        <Skeleton className="h-14 w-full" />
                        <Skeleton className="h-14 w-full" />
                    </div>
                ) : error ? (
                    <p className={settingType.error}>{error}</p>
                ) : items.length === 0 ? (
                    <p className={settingType.hint}>{t("sessions.ended.empty")}</p>
                ) : (
                    <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                        {items.map((item) => (
                            <EndedRow key={item.id} item={item} />
                        ))}
                    </ul>
                )}
                {next ? (
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => void loadOlder()}>
                        {busy ? t("sessions.ended.loadingMore") : t("sessions.ended.more")}
                    </Button>
                ) : null}
                {failed ? <p className={settingType.error}>{t("sessions.ended.moreFailed")}</p> : null}
            </CardBody>
        </Card>
    );
}

function EndedRow({ item }: { item: EndedSessionView }) {
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("components");
    const format = useDisplayFormat();
    const locale = useLocale();
    const open = useSessionDetail();
    const device = item.device ?? t("sessions.ended.unknownDevice");
    const label = `${device} - ${sessionName(item.id)}`;
    const facts = [
        item.country ? countryName(item.country, locale) : null,
        item.signIn ? signInText(tc, item.signIn) : null
    ].filter(Boolean);

    return (
        <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            <button
                type="button"
                onClick={() => open?.({ id: item.id, device: label })}
                className="min-w-0 flex-1 basis-64 text-start"
            >
                <span className="flex min-w-0 items-center gap-2">
                    <span className={cn(settingType.body, "truncate font-medium")} title={label}>
                        {label}
                    </span>
                    <Badge
                        variant={ALARMING.has(item.how) ? "danger" : "neutral"}
                        className="shrink-0"
                    >
                        {t(`sessions.ended.how.${item.how}`)}
                    </Badge>
                </span>
                {facts.length > 0 ? (
                    <span className={cn(settingType.small, "block truncate text-muted-foreground")}>
                        {facts.join(" - ")}
                    </span>
                ) : null}
                <span className={cn(settingType.small, "block text-muted-foreground")}>
                    {t(item.endedAt ? "sessions.ended.span" : "sessions.ended.openSpan", {
                        start: format.dateTime(item.startedAt),
                        end: format.dateTime(item.endedAt ?? item.lastActiveAt)
                    })}
                </span>
            </button>
            <Button variant="ghost" size="sm" asChild className="shrink-0">
                <Link href={`/account/activity?session=${item.id}`}>
                    <History className="size-4 shrink-0" aria-hidden />
                    {t("sessions.ended.actions", { count: item.actions })}
                </Link>
            </Button>
        </li>
    );
}

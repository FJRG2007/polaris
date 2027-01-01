"use client";

/**
 * The outside names the dashboard connects to, the latest first, each with what it
 * is for and the switch that cuts it off.
 */

import { setCutOffAction } from "./actions";
import { useCallback, useEffect, useRef, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { OutboundHostView } from "@/lib/outbound/service";
import {
    Button,
    Card,
    CardBody,
    cn,
    Input,
    SegmentedControl,
    settingType,
    Skeleton,
    Switch
} from "@polaris/ui";

/** How long typing has to stop before the server is asked. */
const TYPING_MS = 250;

interface Page {
    readonly items: readonly OutboundHostView[];
    readonly next: string | null;
}

export function OutboundView() {
    const t = useTranslations("admin");
    const [query, setQuery] = useState("");
    const [only, setOnly] = useState<"all" | "blocked">("all");
    const [page, setPage] = useState<Page | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    // The question on screen: an answer to an older one is dropped.
    const asked = useRef(0);

    const load = useCallback(
        async (cursor: string | null) => {
            const mine = ++asked.current;
            setBusy(true);
            setError(null);
            const params = new URLSearchParams({
                query: query.trim(),
                blocked: only === "blocked" ? "1" : "0",
                ...(cursor ? { cursor } : {})
            });
            try {
                const response = await fetch(`/api/admin/outbound?${params}`);
                if (!response.ok) throw new Error(String(response.status));
                const answer = (await response.json()) as Page;
                if (mine !== asked.current) return;
                setPage((before) =>
                    cursor && before
                        ? { items: [...before.items, ...answer.items], next: answer.next }
                        : answer
                );
            } catch {
                if (mine === asked.current) setError(t("outbound.loadFailed"));
            } finally {
                if (mine === asked.current) setBusy(false);
            }
        },
        [only, query, t]
    );

    useEffect(() => {
        const timer = setTimeout(() => void load(null), query ? TYPING_MS : 0);
        return () => clearTimeout(timer);
    }, [load, query]);

    async function change(host: string, blocked: boolean) {
        const show = (value: boolean) =>
            setPage(
                (before) =>
                    before && {
                        ...before,
                        items: before.items.map((row) =>
                            row.host === host ? { ...row, blocked: value } : row
                        )
                    }
            );
        setError(null);
        show(blocked);
        const result = await setCutOffAction({ host, blocked }).catch(() => ({
            error: t("outbound.saveFailed")
        }));
        if (result.error) {
            show(!blocked);
            setError(result.error);
        }
    }

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                    <Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("outbound.search")}
                        aria-label={t("outbound.search")}
                        autoCapitalize="none"
                        spellCheck={false}
                        className="min-w-0 flex-1 basis-48"
                    />
                    <SegmentedControl
                        aria-label={t("outbound.filter")}
                        value={only}
                        onValueChange={setOnly}
                        options={[
                            { value: "all", label: t("outbound.all") },
                            { value: "blocked", label: t("outbound.cutOff") }
                        ]}
                    />
                </div>
                {error ? (
                    <div role="alert" className="flex flex-wrap items-center gap-2">
                        <p className={settingType.error}>{error}</p>
                        <Button size="sm" variant="outline" onClick={() => void load(null)}>
                            {t("outbound.retry")}
                        </Button>
                    </div>
                ) : null}
                {page === null ? (
                    error ? null : (
                        <div className="flex flex-col gap-3" aria-busy>
                            {[0, 1, 2, 3].map((row) => (
                                <Skeleton key={row} className="h-10 w-full" />
                            ))}
                        </div>
                    )
                ) : page.items.length === 0 ? (
                    <p className={cn(settingType.body, "py-6 text-center text-muted-foreground")}>
                        {query.trim() || only === "blocked"
                            ? t("outbound.noMatch")
                            : t("outbound.empty")}
                    </p>
                ) : (
                    <ul className="divide-y divide-border">
                        {page.items.map((row) => (
                            <li key={row.host} className="flex items-center gap-3 py-2.5">
                                <div className="min-w-0 flex-1">
                                    <p
                                        className={cn(settingType.body, "truncate font-medium")}
                                        title={row.host}
                                    >
                                        {row.host}
                                    </p>
                                    <p className={settingType.hint}>
                                        {row.purpose
                                            ? t(`outbound.purposes.${row.purpose}`)
                                            : t("outbound.broughtIn")}
                                        {" - "}
                                        {row.blocked ? (
                                            t("outbound.isCutOff")
                                        ) : (
                                            <RelativeTime iso={row.lastAt} />
                                        )}
                                    </p>
                                </div>
                                <Switch
                                    checked={!row.blocked}
                                    onChange={(allowed) => void change(row.host, !allowed)}
                                    aria-label={t("outbound.allow", { host: row.host })}
                                />
                            </li>
                        ))}
                    </ul>
                )}
                {page?.next ? (
                    <Button
                        size="sm"
                        variant="outline"
                        className="self-center"
                        disabled={busy}
                        onClick={() => void load(page.next)}
                    >
                        {t("outbound.more")}
                    </Button>
                ) : null}
                <p className={settingType.hint}>{t("outbound.limits")}</p>
            </CardBody>
        </Card>
    );
}

"use client";

/**
 * The Hub's own GGUF repositories for what was typed, under the catalog's
 * cards when the list is narrowed to models that run on a computer or a
 * server: every build the Hub has, not only the ones the daily catalog holds.
 * Shown only to somebody with a place to download to; anybody else gets
 * nothing here rather than an error.
 */

import { useDisplayFormat } from "@/components/display-format";
import { Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { HfSearchHit } from "@/lib/polar/local-models/hf";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Badge, Button, cn, SegmentedControl, Select, settingType, Skeleton } from "@polaris/ui";

const SORTS = ["downloads", "likes", "trending", "updated"] as const;

export function HubResults({
    query,
    onDownload
}: {
    query: string;
    onDownload: (repo: string, name: string) => void;
}) {
    const display = useDisplayFormat();
    const t = useTranslations("modelMarket");
    const [sort, setSort] = useState<(typeof SORTS)[number]>("downloads");
    const [format, setFormat] = useState<"gguf" | "mlx">("gguf");
    const [hits, setHits] = useState<HfSearchHit[] | null>(null);
    const [state, setState] = useState<"idle" | "hidden" | "failed">("idle");
    const ticket = useRef(0);

    useEffect(() => {
        const mine = ++ticket.current;
        const trimmed = query.trim();
        setHits(null);
        if (!trimmed) return;
        // Typed words settle before the Hub is asked; the server caches each answer too.
        const timer = setTimeout(() => {
            const params = new URLSearchParams({ q: trimmed, sort, format });
            fetch(`/api/polar/marketplace/local?${params.toString()}`, { cache: "no-store" })
                .then(async (response) => {
                    if (mine !== ticket.current) return;
                    if (response.status === 403) return setState("hidden");
                    if (!response.ok) return setState("failed");
                    const data = (await response.json()) as { hits?: HfSearchHit[] };
                    setState("idle");
                    setHits(data.hits ?? []);
                })
                .catch(() => mine === ticket.current && setState("failed"));
        }, 400);
        return () => clearTimeout(timer);
    }, [query, sort, format]);

    if (!query.trim() || state === "hidden") return null;
    return (
        <section className="flex min-w-0 flex-col gap-2" aria-labelledby="market-hub-title">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3
                    id="market-hub-title"
                    className={cn(settingType.body, "min-w-0 flex-1 font-medium")}
                >
                    {t("hub.title")}
                </h3>
                <SegmentedControl
                    aria-label={t("hub.format")}
                    value={format}
                    onValueChange={setFormat}
                    options={[
                        // File formats' own names, the same in every language.
                        { value: "gguf", label: "GGUF" }, // i18n-ignore
                        { value: "mlx", label: "MLX" } // i18n-ignore
                    ]}
                />
                <Select
                    aria-label={t("hub.sort")}
                    className="w-40"
                    value={sort}
                    onValueChange={(value) => setSort(value as (typeof SORTS)[number])}
                    options={SORTS.map((value) => ({ value, label: t(`hub.sorts.${value}`) }))}
                />
            </div>
            {format === "mlx" ? <p className={settingType.hint}>{t("hub.mlx")}</p> : null}
            {state === "failed" ? (
                <p className={cn(settingType.hint, "text-danger")} role="alert">
                    {t("hub.failed")}
                </p>
            ) : hits === null ? (
                <Skeleton className="h-24 w-full" />
            ) : hits.length === 0 ? (
                <p className={settingType.hint}>{t("hub.empty")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
                    {hits.map((hit) => (
                        <li key={hit.id} className="flex min-w-0 flex-wrap items-center gap-2 p-3">
                            <a
                                href={`https://huggingface.co/${hit.id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={cn(
                                    settingType.body,
                                    "min-w-0 flex-[1_1_14rem] truncate font-medium text-foreground underline-offset-2 hover:underline"
                                )}
                                title={hit.id}
                            >
                                {hit.id}
                            </a>
                            {hit.uses.map((use) => (
                                <Badge key={use}>{t(`hub.uses.${use}`)}</Badge>
                            ))}
                            {hit.gated ? <Badge variant="warning">{t("hub.gated")}</Badge> : null}
                            <span className={cn(settingType.small, "text-muted-foreground")}>
                                {t("hub.stats", {
                                    downloads: display.number(hit.downloads),
                                    likes: display.number(hit.likes)
                                })}
                            </span>
                            {hit.format === "gguf" ? (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() =>
                                        onDownload(hit.id, hit.id.split("/")[1] ?? hit.id)
                                    }
                                >
                                    <Download className="size-3.5" aria-hidden />
                                    {t("card.download")}
                                </Button>
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

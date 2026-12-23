"use client";

/**
 * What Polaris itself is using, on the machine it runs on.
 *
 * The Containers table lists the control plane's own containers alongside
 * everything deployed, which answers "is it running" and not "what does it cost".
 * That question was only answerable by reading the table and adding it up by eye -
 * and by knowing which of those containers are Polaris in the first place, which
 * their names do not reliably say.
 *
 * Only on the local host, because that is the machine Polaris is installed on. It
 * arrives after the table rather than with it: measuring means inspecting every
 * part and asking each one how big its volumes are, and the page must not wait on
 * that.
 */

import { Fragment, useCallback, useRef, useState } from "react";
import { formatBytes } from "@polaris/core";
import { ChevronDown, ChevronRight, RefreshCw, Sparkles } from "lucide-react";
import { useLiveRead } from "@/components/use-live-resource";
import { partCatalogKey } from "@/lib/polaris-part-keys";
import { containerStateLabel, helperLabel } from "./container-words";
import { groupContainers, helperKind, type ContainerGroup } from "./container-groups";
import { Button, Card, CardBody, Skeleton, cn } from "@polaris/ui";
import { footprintDiskBytes, type FootprintPart, type PolarisFootprint } from "./types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceKey, NamespaceTranslator } from "@/lib/i18n/types";

type Words = NamespaceTranslator<"components">;

function partWords(t: Words, part: FootprintPart): { label: string; summary: string } {
    const key = partCatalogKey(part.label);
    if (!key) return { label: part.label, summary: part.summary };
    return {
        label: t(`footprint.parts.${key}.label` as NamespaceKey<"components">),
        summary: t(`footprint.parts.${key}.summary` as NamespaceKey<"components">)
    };
}

/** Slow to measure and slow to change: a stack that has just been asked how big it
 *  is will give the same answer for a good while. */
const REFRESH_MS = 5 * 60_000;

export function PolarisFootprintCard() {
    const t = useTranslations("components");
    // Set for the next read only, so the button gets a measurement taken now while
    // the poll behind it goes on sharing the one the server is holding - which is
    // what keeps a page open in two tabs from measuring the stack twice.
    const forced = useRef(false);

    const load = useCallback(
        async (signal: AbortSignal): Promise<PolarisFootprint> => {
            const fresh = forced.current;
            forced.current = false;
            const response = await fetch(`/api/polaris/footprint${fresh ? "?fresh=1" : ""}`, {
                cache: "no-store",
                signal
            });
            const body: unknown = await response.json();
            if (!response.ok) {
                throw new Error(
                    typeof body === "object" && body !== null && "error" in body
                        ? String((body as { error: unknown }).error)
                        : t("footprint.noReason")
                );
            }
            return body as PolarisFootprint;
        },
        [t]
    );

    const {
        data: footprint,
        loading,
        error,
        stale,
        refreshing,
        refresh
    } = useLiveRead<PolarisFootprint>({
        load,
        cacheKey: "polaris.footprint",
        intervalMs: REFRESH_MS
    });

    const measureAgain = (): void => {
        forced.current = true;
        refresh();
    };

    const problem = error ?? stale;

    return (
        <Card className="mb-4">
            <CardBody className="flex flex-col gap-3 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-medium">
                        <Sparkles className="size-4 text-muted-foreground" />
                        {t("footprint.title")}
                    </div>
                    <Button size="sm" variant="ghost" onClick={measureAgain} disabled={refreshing}>
                        <RefreshCw className="size-4" />
                        {t("footprint.measure")}
                    </Button>
                </div>

                {problem && (
                    <p className="text-sm text-danger">
                        {t("footprint.failed", { reason: problem })}
                    </p>
                )}

                {footprint ? (
                    <Totals footprint={footprint} />
                ) : loading ? (
                    <Skeleton className="h-4 w-72" />
                ) : null}

                {(footprint || loading) && (
                    <div className="overflow-x-auto">
                        <table className="w-full min-w-[38rem] text-sm">
                            <thead className="text-start text-xs text-muted-foreground">
                                <tr>
                                    <th className="py-1 pe-3 font-medium">
                                        {t("footprint.columns.part")}
                                    </th>
                                    <th className="py-1 pe-3 font-medium">
                                        {t("footprint.columns.cpu")}
                                    </th>
                                    <th className="py-1 pe-3 font-medium">
                                        {t("footprint.columns.memory")}
                                    </th>
                                    <th className="py-1 font-medium">
                                        {t("footprint.columns.disk")}
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {footprint
                                    ? groupContainers(footprint.parts).map((group) => (
                                          <PartGroup key={group.main.id} group={group} />
                                      ))
                                    : [0, 1, 2, 3].map((row) => <PartRowSkeleton key={row} />)}
                            </tbody>
                        </table>
                    </div>
                )}
            </CardBody>
        </Card>
    );
}

/** The three numbers the card exists to give, in one line. */
function Totals({ footprint }: { footprint: PolarisFootprint }) {
    const disk = footprintDiskBytes(footprint);
    // Optional against the type, on purpose. An update rolls over without going
    // down, so for a few seconds the container still serving this endpoint can be
    // the previous one - and this figure is newer than some of those. Reading it
    // as though it were always there turns a stale answer into a blank screen.
    const rest = footprint.rest as PolarisFootprint["rest"] | undefined;
    const t = useTranslations("components");
    const strong = (chunks: React.ReactNode) => (
        <span key="strong" className="font-medium text-foreground">
            {chunks}
        </span>
    );
    return (
        <p className="text-sm text-muted-foreground">
            {t.rich("footprint.totals", {
                memory: formatBytes(footprint.memUsedBytes),
                machine: footprint.memTotalBytes ? "yes" : "no",
                total: footprint.memTotalBytes ? formatBytes(footprint.memTotalBytes) : "",
                cpu: footprint.cpuPercent,
                complete: footprint.diskComplete ? "yes" : "no",
                disk: formatBytes(disk),
                images: formatBytes(footprint.imageBytes),
                data: formatBytes(footprint.volumeBytes),
                written: formatBytes(footprint.writableBytes),
                b: strong
            })}
            {rest && rest.containers > 0 ? (
                <>
                    {" "}
                    {t.rich("footprint.rest", {
                        count: rest.containers,
                        memory: formatBytes(rest.memUsedBytes),
                        cpu: rest.cpuPercent,
                        b: strong
                    })}
                </>
            ) : null}
        </p>
    );
}

/** A part's row before it has been measured, shaped like the row that replaces
 *  it - a name with two lines under it, then three figures - so the table does
 *  not jump when the reading lands. */
function PartRowSkeleton() {
    return (
        <tr className="border-t border-border align-top">
            <td className="py-2 pe-3">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="mt-1 h-3 w-48" />
                <Skeleton className="mt-1 h-3 w-24" />
            </td>
            <td className="py-2 pe-3">
                <Skeleton className="h-4 w-10" />
            </td>
            <td className="py-2 pe-3">
                <Skeleton className="h-4 w-14" />
            </td>
            <td className="py-2">
                <Skeleton className="h-4 w-14" />
            </td>
        </tr>
    );
}

/** What some containers cost together: a volume or an image two of them share
 *  is on disk once. */
function partTotals(parts: readonly FootprintPart[]) {
    const sum = (values: (number | null)[]): number | null =>
        values.every((value) => value === null)
            ? null
            : values.reduce<number>((total, value) => total + (value ?? 0), 0);
    const volumes = new Map(
        parts.flatMap((part) => part.volumes).map((volume) => [volume.name, volume])
    );
    const images = new Map(parts.map((part) => [part.image, part.imageBytes]));
    const cpu = sum(parts.map((part) => part.cpuPercent));
    return {
        cpuPercent: cpu === null ? null : Math.round(cpu * 100) / 100,
        memUsedBytes: sum(parts.map((part) => part.memUsedBytes)),
        imageBytes: sum([...images.values()]),
        writableBytes: sum(parts.map((part) => part.writableBytes)),
        volumes: [...volumes.values()]
    };
}

/** One row per service, its figures summed with its helpers', which open under
 *  it one by one. */
function PartGroup({ group }: { group: ContainerGroup<FootprintPart> }) {
    const [open, setOpen] = useState(false);
    const t = useTranslations("components");
    const tc = useTranslations("containers");
    const { main, helpers, orphan } = group;
    const words = partWords(t, main);
    const all = [main, ...helpers];
    // Whichever of them is not running is the state worth naming.
    const stopped = all.find((part) => part.state !== "running");
    return (
        <Fragment>
            <PartRow
                part={main}
                label={words.label}
                summary={orphan ? tc(`helpers.orphan.${orphan}`) : words.summary}
                totals={partTotals(all)}
                state={stopped ? containerStateLabel(tc, stopped.state) : null}
                toggle={
                    helpers.length ? (
                        <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 gap-1 px-1.5 text-xs text-muted-foreground"
                            aria-expanded={open}
                            onClick={() => setOpen((value) => !value)}
                        >
                            {open ? (
                                <ChevronDown className="size-3.5 shrink-0" />
                            ) : (
                                <ChevronRight className="size-3.5 shrink-0 rtl:rotate-180" />
                            )}
                            {tc("helpers.parts", { count: all.length })}
                        </Button>
                    ) : null
                }
            />
            {open
                ? all.map((part) => (
                      <PartRow
                          key={part.id}
                          nested
                          part={part}
                          label={
                              part === main
                                  ? tc("helpers.main")
                                  : helperLabel(tc, helperKind(part), words.label)
                          }
                          summary=""
                          totals={partTotals([part])}
                          state={
                              part.state === "running" ? null : containerStateLabel(tc, part.state)
                          }
                      />
                  ))
                : null}
        </Fragment>
    );
}

function PartRow({
    part,
    label,
    summary,
    totals,
    state,
    toggle = null,
    nested = false
}: {
    part: FootprintPart;
    label: string;
    summary: string;
    totals: ReturnType<typeof partTotals>;
    state: string | null;
    toggle?: React.ReactNode;
    nested?: boolean;
}) {
    const volumes = totals.volumes.reduce((total, volume) => total + (volume.usedBytes ?? 0), 0);
    const disk = (totals.imageBytes ?? 0) + (totals.writableBytes ?? 0) + volumes;
    const t = useTranslations("components");
    return (
        <tr className="border-t border-border align-top">
            <td className={cn("py-2 pe-3", nested && "ps-6")}>
                <div className={nested ? undefined : "font-medium"}>{label}</div>
                {summary && <div className="text-xs text-muted-foreground">{summary}</div>}
                <div className="truncate text-xs text-muted-foreground/80" title={part.image}>
                    {part.name}
                    {state ? ` - ${state}` : ""}
                </div>
                {toggle}
            </td>
            <td className="py-2 pe-3 text-muted-foreground">
                {totals.cpuPercent === null ? "-" : `${totals.cpuPercent}%`}
            </td>
            <td className="py-2 pe-3 text-muted-foreground">
                {totals.memUsedBytes === null ? "-" : formatBytes(totals.memUsedBytes)}
            </td>
            <td
                className="py-2 text-muted-foreground"
                title={[
                    totals.imageBytes === null
                        ? null
                        : t("footprint.image", { size: formatBytes(totals.imageBytes) }),
                    totals.writableBytes === null
                        ? null
                        : t("footprint.written", { size: formatBytes(totals.writableBytes) }),
                    ...totals.volumes.map(
                        (volume) =>
                            `${volume.name} ${volume.usedBytes === null ? t("footprint.notMeasured") : formatBytes(volume.usedBytes)}`
                    )
                ]
                    .filter(Boolean)
                    .join("\n")}
            >
                {disk === 0 ? "-" : formatBytes(disk)}
            </td>
        </tr>
    );
}

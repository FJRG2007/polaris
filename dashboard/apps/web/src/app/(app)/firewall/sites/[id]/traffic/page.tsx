import Link from "next/link";
import { loadSite } from "@/app/(app)/firewall/sites/load-site";
import { getLocale, getTranslations } from "@/lib/i18n/request";
import type { SiteTopEntry } from "@/lib/firewall/site-traffic";
import { SiteFrame } from "@/app/(app)/firewall/sites/site-frame";
import { SITE_TRAFFIC_WINDOWS, siteTraffic } from "@/lib/firewall/site-traffic-service";

export const dynamic = "force-dynamic";

/** What passed through the site: requests, what the firewall turned away, where from
 *  and what was asked for - folded from the edge log, keyed by the site's router. */
export default async function SiteTrafficPage({
    params,
    searchParams
}: {
    params: Promise<{ id: string }>;
    searchParams: Promise<{ hours?: string }>;
}) {
    const [{ id }, { hours }] = await Promise.all([params, searchParams]);
    const { site } = await loadSite(id);
    const t = await getTranslations("firewall");
    const locale = await getLocale();
    const asked = Number(hours);
    const window = (SITE_TRAFFIC_WINDOWS as readonly number[]).includes(asked) ? asked : 24;
    const traffic = await siteTraffic(site.id, window).catch(() => null);
    const names = new Intl.DisplayNames([locale], { type: "region" });
    const number = new Intl.NumberFormat(locale);
    const base = `/firewall/sites/${site.id}/traffic`;
    const peak = Math.max(1, ...(traffic?.series.map((point) => point.requests) ?? [0]));
    const country = (code: string): string => {
        try {
            return names.of(code) ?? code;
        } catch {
            return code;
        }
    };

    return (
        <SiteFrame site={site} tab="traffic">
            <section className="flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold">{t("sites.traffic.title")}</h2>
                    <nav aria-label={t("sites.traffic.window")} className="flex gap-1">
                        {SITE_TRAFFIC_WINDOWS.map((option) => (
                            <Link
                                key={option}
                                href={`${base}?hours=${option}`}
                                aria-current={option === window ? "page" : undefined}
                                className={`rounded-md px-2 py-1 text-xs ${
                                    option === window
                                        ? "bg-muted text-foreground"
                                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                                }`}
                            >
                                {t(`sites.traffic.windows.${option}`)}
                            </Link>
                        ))}
                    </nav>
                </div>
                {!traffic ? (
                    <p className="text-sm text-muted-foreground">{t("sites.traffic.unavailable")}</p>
                ) : traffic.total === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">
                        {t("sites.traffic.empty")}
                    </p>
                ) : (
                    <>
                        <div className="flex flex-wrap gap-6">
                            <Stat label={t("sites.traffic.requests")} value={number.format(traffic.total)} />
                            <Stat
                                label={t("sites.traffic.blocked")}
                                value={number.format(traffic.blocked)}
                                danger
                            />
                            <Stat
                                label={t("sites.traffic.share")}
                                value={`${((traffic.blocked / traffic.total) * 100).toFixed(1)}%`}
                            />
                        </div>
                        <div
                            role="img"
                            aria-label={t("sites.traffic.chart")}
                            className="flex h-16 items-end gap-px"
                        >
                            {traffic.series.map((point) => (
                                <div
                                    key={point.t}
                                    className="relative flex-1 rounded-sm bg-primary/30"
                                    style={{ height: `${Math.max(2, (point.requests / peak) * 100)}%` }}
                                    title={`${new Date(point.t).toLocaleString(locale)}: ${point.requests}`}
                                >
                                    {point.blocked > 0 ? (
                                        <div
                                            className="absolute inset-x-0 bottom-0 rounded-sm bg-danger"
                                            style={{ height: `${(point.blocked / point.requests) * 100}%` }}
                                        />
                                    ) : null}
                                </div>
                            ))}
                        </div>
                        <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
                            <TopList
                                title={t("sites.traffic.countries")}
                                entries={traffic.topCountries}
                                label={country}
                                empty={t("sites.traffic.none")}
                            />
                            <TopList
                                title={t("sites.traffic.paths")}
                                entries={traffic.topPaths}
                                empty={t("sites.traffic.none")}
                            />
                            <TopList
                                title={t("sites.traffic.blockedPaths")}
                                entries={traffic.topBlockedPaths}
                                empty={t("sites.traffic.none")}
                            />
                        </div>
                        <p className="text-xs text-muted-foreground">{t("sites.traffic.note")}</p>
                    </>
                )}
            </section>
        </SiteFrame>
    );
}

function Stat({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
    return (
        <div>
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className={`text-xl font-semibold ${danger ? "text-danger" : ""}`}>{value}</div>
        </div>
    );
}

function TopList({
    title,
    entries,
    empty,
    label
}: {
    title: string;
    entries: readonly SiteTopEntry[];
    empty: string;
    label?: (value: string) => string;
}) {
    return (
        <div className="min-w-0">
            <div className="mb-1.5 text-xs font-medium text-muted-foreground">{title}</div>
            {entries.length === 0 ? (
                <p className="text-xs text-muted-foreground">{empty}</p>
            ) : (
                <ul className="flex flex-col gap-1">
                    {entries.map((entry) => {
                        const text = label ? label(entry.value) : entry.value;
                        return (
                            <li key={entry.value} className="flex items-baseline justify-between gap-2 text-xs">
                                <span className={`min-w-0 truncate ${label ? "" : "font-mono"}`} title={text}>
                                    {text}
                                </span>
                                <span className="shrink-0 tabular-nums text-muted-foreground">
                                    {entry.count}
                                </span>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}

import Link from "next/link";
import { requirePermission } from "@/lib/session";
import { Globe, Plus, Search } from "lucide-react";
import { getTranslations } from "@/lib/i18n/request";
import { listSites } from "@/lib/firewall/site-service";
import { siteProgress } from "@/lib/firewall/protected-site";
import { Badge, EmptyState, buttonVariants } from "@polaris/ui";

export const dynamic = "force-dynamic";

/** The caller's protected sites: searched and paged in the database, one row per site. */
export default async function SitesPage({
    searchParams
}: {
    searchParams: Promise<{ q?: string; after?: string }>;
}) {
    const { q, after } = await searchParams;
    const user = await requirePermission("deploy.manage");
    const t = await getTranslations("firewall");
    const query = (q ?? "").trim().slice(0, 100);
    const page = await listSites(user.id, {
        query,
        cursor: /^[0-9a-f-]{36}$/i.test(after ?? "") ? (after ?? null) : null,
        limit: 50
    });
    return (
        <div className="flex w-full flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                    <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                        {t("sites.title")}
                    </h1>
                    <p className="max-w-2xl text-sm text-muted-foreground">{t("sites.intro")}</p>
                </div>
                <Link href="/firewall/sites/new" className={buttonVariants({ size: "sm" })}>
                    <Plus className="size-4" aria-hidden="true" />
                    {t("sites.add")}
                </Link>
            </div>
            <form action="/firewall/sites" className="relative max-w-sm">
                <Search
                    className="pointer-events-none absolute start-2.5 top-2.5 size-4 text-muted-foreground"
                    aria-hidden="true"
                />
                <input
                    name="q"
                    defaultValue={query}
                    aria-label={t("sites.search")}
                    placeholder={t("sites.search")}
                    className="h-9 w-full rounded-md border border-border bg-background ps-8 pe-3 text-sm"
                />
            </form>
            {page.items.length === 0 ? (
                <EmptyState
                    icon={<Globe className="size-5" aria-hidden="true" />}
                    title={query ? t("sites.none") : t("sites.empty")}
                    description={query ? undefined : t("sites.emptyHint")}
                />
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                    {page.items.map((site) => {
                        const state = siteProgress(site).state;
                        return (
                            <li key={site.id}>
                                <Link
                                    href={`/firewall/sites/${site.id}`}
                                    className="flex min-w-0 items-center justify-between gap-3 px-4 py-3 hover:bg-muted/50"
                                >
                                    <span className="flex min-w-0 flex-col">
                                        <span
                                            className="truncate text-sm font-medium"
                                            title={site.hostname}
                                        >
                                            {site.hostname}
                                        </span>
                                        <span
                                            className="truncate text-xs text-muted-foreground"
                                            title={site.originUrl}
                                        >
                                            {site.originUrl}
                                        </span>
                                    </span>
                                    <Badge
                                        variant={
                                            state === "live"
                                                ? "success"
                                                : state === "off"
                                                  ? "neutral"
                                                  : "warning"
                                        }
                                    >
                                        {t(`sites.state.${state}`)}
                                    </Badge>
                                </Link>
                            </li>
                        );
                    })}
                </ul>
            )}
            {page.next ? (
                <Link
                    href={`/firewall/sites?${new URLSearchParams({ ...(query ? { q: query } : {}), after: page.next })}`}
                    className={`${buttonVariants({ size: "sm", variant: "secondary" })} w-fit`}
                >
                    {t("sites.more")}
                </Link>
            ) : null}
        </div>
    );
}

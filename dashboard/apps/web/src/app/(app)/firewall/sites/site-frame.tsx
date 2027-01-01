import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft, Check } from "lucide-react";
import { Badge, buttonVariants } from "@polaris/ui";
import { getTranslations } from "@/lib/i18n/request";
import {
    siteProgress,
    stepReachable,
    type SiteStep
} from "@/lib/firewall/protected-site";
import type { SiteRow } from "@/lib/firewall/site-service";

export type SiteTab = Exclude<SiteStep, "method"> | "traffic" | "rules" | "protections" | "settings";

/**
 * The header every page of one site shares: its name and state, the setup steps as
 * links (a step is a link only once the ones before it are done), and the two pages
 * that are not steps - its rules and its settings. Each is a route of its own.
 */
export async function SiteFrame({
    site,
    tab,
    children
}: {
    site: SiteRow;
    tab: SiteTab;
    children: ReactNode;
}) {
    const t = await getTranslations("firewall");
    const progress = siteProgress(site);
    const steps = progress.steps.filter((step) => step !== "method");
    const base = `/firewall/sites/${site.id}`;
    const look = (active: boolean) =>
        buttonVariants({ size: "sm", variant: active ? "secondary" : "ghost" });
    const state = progress.state;
    return (
        <div className="flex w-full flex-col gap-5">
            <div className="flex flex-col gap-2">
                <Link
                    href="/firewall/sites"
                    className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                >
                    <ArrowLeft className="size-3.5" aria-hidden="true" />
                    {t("sites.back")}
                </Link>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h1
                        className="min-w-0 truncate text-[1.0625rem] font-semibold tracking-tight"
                        title={site.hostname}
                    >
                        {site.hostname}
                    </h1>
                    <Badge
                        variant={state === "live" ? "success" : state === "off" ? "neutral" : "warning"}
                    >
                        {t(`sites.state.${state}`)}
                    </Badge>
                </div>
            </div>
            <nav aria-label={t("sites.steps")} className="flex flex-wrap items-center gap-1">
                {steps.map((step) => {
                    const done = progress.done[step];
                    const inner = (
                        <>
                            {t(`sites.stepName.${step}`)}
                            {done ? <Check className="size-3.5" aria-hidden="true" /> : null}
                        </>
                    );
                    return stepReachable(progress, step) ? (
                        <Link
                            key={step}
                            href={`${base}/${step}`}
                            className={look(tab === step)}
                            aria-current={tab === step ? "page" : undefined}
                        >
                            {inner}
                        </Link>
                    ) : (
                        <span
                            key={step}
                            className={`${look(false)} pointer-events-none opacity-50`}
                            aria-disabled="true"
                        >
                            {inner}
                        </span>
                    );
                })}
                <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
                <Link
                    href={`${base}/traffic`}
                    className={look(tab === "traffic")}
                    aria-current={tab === "traffic" ? "page" : undefined}
                >
                    {t("sites.traffic.tab")}
                </Link>
                <Link
                    href={`${base}/rules`}
                    className={look(tab === "rules")}
                    aria-current={tab === "rules" ? "page" : undefined}
                >
                    {t("sites.rules")}
                </Link>
                <Link
                    href={`${base}/protections`}
                    className={look(tab === "protections")}
                    aria-current={tab === "protections" ? "page" : undefined}
                >
                    {t("protections.title")}
                </Link>
                <Link
                    href={`${base}/settings`}
                    className={look(tab === "settings")}
                    aria-current={tab === "settings" ? "page" : undefined}
                >
                    {t("sites.settingsTab")}
                </Link>
            </nav>
            {children}
        </div>
    );
}

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "@/lib/i18n/request";
import { buttonVariants, CopyButton } from "@polaris/ui";
import { recordTarget } from "@/lib/firewall/site-probes";
import { loadSite } from "@/app/(app)/firewall/sites/load-site";
import { SiteFrame } from "@/app/(app)/firewall/sites/site-frame";
import { StepPanel } from "@/app/(app)/firewall/sites/step-panel";
import { LiveButton } from "@/app/(app)/firewall/sites/live-button";
import { ConnectorPanel } from "@/app/(app)/firewall/sites/connector-panel";
import { connectorView } from "@/lib/firewall/site-service";
import { dnsInstruction, siteProgress, stepReachable, type SiteStep } from "@/lib/firewall/protected-site";

export const dynamic = "force-dynamic";

const PAGES = ["connector", "dns", "certificate", "origin", "live"] as const;
type StepPage = (typeof PAGES)[number];

/** One step of onboarding, each its own page: the record, the certificate, the origin, live. */
export default async function SiteStepPage({
    params
}: {
    params: Promise<{ id: string; step: string }>;
}) {
    const { id, step } = await params;
    if (!(PAGES as readonly string[]).includes(step)) notFound();
    const page = step as StepPage;
    const { site, userId } = await loadSite(id);
    const progress = siteProgress(site);
    // A link cannot skip ahead of what is proven: it lands on the step the site is at.
    if (!stepReachable(progress, page as SiteStep)) {
        redirect(`/firewall/sites/${site.id}/${progress.current}`);
    }
    const t = await getTranslations("firewall");
    const base = `/firewall/sites/${site.id}`;
    const next: Record<StepPage, string> = {
        connector: `${base}/dns`,
        dns: `${base}/certificate`,
        certificate: `${base}/origin`,
        origin: `${base}/live`,
        live: `${base}/traffic`
    };
    const connector = page === "connector" ? await connectorView(userId, site) : null;

    return (
        <SiteFrame site={site} tab={page}>
            <section className="flex max-w-2xl flex-col gap-4">
                <div className="flex flex-col gap-1">
                    <h2 className="text-sm font-semibold">{t(`sites.${page}.title`)}</h2>
                    <p className="text-sm text-muted-foreground">{t(`sites.${page}.hint`)}</p>
                </div>

                {page === "dns" ? <DnsRecord hostname={site.hostname} /> : null}

                {page === "connector" && connector ? (
                    <ConnectorPanel
                        siteId={site.id}
                        initial={connector.status}
                        commands={connector.commands}
                        remove={connector.remove}
                        nextHref={next.connector}
                    />
                ) : null}

                {page === "origin" && site.mode === "tunnel" ? (
                    <p className="text-sm text-muted-foreground">{t("sites.origin.viaTunnel")}</p>
                ) : null}

                {page === "origin" ? (
                    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
                        <dt className="text-muted-foreground">{t("sites.origin.address")}</dt>
                        <dd className="truncate" title={site.originUrl}>
                            {site.originUrl}
                        </dd>
                        <dt className="text-muted-foreground">{t("sites.origin.encryption")}</dt>
                        <dd>{t(`sites.new.tls${site.tlsMode === "flexible" ? "Flexible" : site.tlsMode === "strict" ? "Strict" : "Full"}`)}</dd>
                    </dl>
                ) : null}

                {page === "live" ? (
                    progress.done.live ? (
                        <div className="flex flex-col gap-3">
                            <p className="text-sm">{t("sites.live.isLive")}</p>
                            <div className="flex flex-wrap gap-2">
                                <Link href={`${base}/traffic`} className={buttonVariants({ size: "sm" })}>
                                    {t("sites.live.openTraffic")}
                                </Link>
                                <Link href={`${base}/rules`} className={buttonVariants({ size: "sm", variant: "secondary" })}>
                                    {t("sites.live.openRules")}
                                </Link>
                                <a
                                    href={`https://${site.hostname}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={buttonVariants({ size: "sm", variant: "ghost" })}
                                >
                                    {t("sites.live.visit")}
                                </a>
                            </div>
                        </div>
                    ) : (
                        <LiveButton siteId={site.id} nextHref={next.live} />
                    )
                ) : page === "connector" ? null : (
                    <StepPanel
                        siteId={site.id}
                        step={page}
                        done={progress.done[page]}
                        detail={
                            page === "dns"
                                ? site.dnsDetail
                                : page === "certificate"
                                  ? site.certDetail
                                  : site.originDetail
                        }
                        nextHref={next[page]}
                        poll={page !== "origin"}
                    />
                )}
            </section>
        </SiteFrame>
    );
}

/** The exact record to type at the registrar, each value copyable. */
async function DnsRecord({ hostname }: { hostname: string }) {
    const t = await getTranslations("firewall");
    const address = await recordTarget();
    if (!address) {
        return <p className="text-sm text-warning">{t("sites.dns.noAddress")}</p>;
    }
    const record = dnsInstruction(hostname, address);
    const rows = [
        [t("sites.dns.type"), record.type],
        [t("sites.dns.name"), record.name],
        [t("sites.dns.value"), record.value]
    ] as const;
    return (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 rounded-md border border-border p-3 text-sm">
            {rows.map(([label, value]) => (
                <div key={label} className="contents">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="flex min-w-0 items-center gap-2">
                        <code className="min-w-0 truncate font-mono" title={value}>
                            {value}
                        </code>
                        <CopyButton value={value} />
                    </dd>
                </div>
            ))}
        </dl>
    );
}

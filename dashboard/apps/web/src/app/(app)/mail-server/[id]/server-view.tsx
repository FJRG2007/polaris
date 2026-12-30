"use client";

/**
 * One mail server: a header, a row of tabs, and the tab's panel. The tab is in
 * the address (`?tab=`) so a notification can open the panel it is about.
 */

import { usePageSections } from "@/components/page-sections";
import Link from "next/link";
import { DnsTab } from "./dns-tab";
import { RulesTab } from "./rules-tab";
import { ArrowLeft, LayoutDashboard, Globe, Inbox, Forward, Send, Filter, BarChart3, Archive } from "lucide-react";
import { BackupsTab } from "./backups-tab";
import { ReportsTab } from "./reports-tab";
import { SendingTab } from "./sending-tab";
import { OverviewTab, type OverviewSeed } from "./overview-tab";
import { ForwardsTab } from "./forwards-tab";
import { MailboxesTab } from "./mailboxes-tab";
import { Card, CardBody } from "@polaris/ui";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** The tabs, in order; each one's name is `tabs.<id>` in the catalog. */
const TABS = [
    { id: "overview", icon: LayoutDashboard },
    { id: "domains", icon: Globe },
    { id: "mailboxes", icon: Inbox },
    { id: "forwards", icon: Forward },
    { id: "sending", icon: Send },
    { id: "rules", icon: Filter },
    { id: "reports", icon: BarChart3 },
    { id: "backups", icon: Archive }
] as const;

type TabId = (typeof TABS)[number]["id"];

export function ServerView({
    serverId,
    hostname,
    seed
}: {
    serverId: string;
    hostname: string;
    /** What the page already read to check access, so the overview's header is
     *  drawn at once. */
    seed: OverviewSeed;
}) {
    const t = useTranslations("mailServer");
    const router = useRouter();
    const params = useSearchParams();
    const asked = params.get("tab");
    const tab: TabId = TABS.some((entry) => entry.id === asked) ? (asked as TabId) : "overview";

    function choose(next: TabId): void {
        const query = new URLSearchParams(params.toString());
        if (next === "overview") query.delete("tab");
        else query.set("tab", next);
        const search = query.toString();
        router.replace(`/mail-server/${serverId}${search ? `?${search}` : ""}`, {
            scroll: false
        });
    }

    usePageSections("mail-server", {
        heading: hostname,
        sections: TABS.map((entry) => ({ ...entry, label: t(`tabs.${entry.id}`) })),
        current: tab,
        onSelect: (id) => choose(id as TabId)
    });

    return (
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
            <div className="flex items-center gap-2">
                <Link data-swipe-back
                    href="/mail-server"
                    className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-label={t("view.back")}
                    title={t("view.back")}
                >
                    <ArrowLeft className="size-4" />
                </Link>
                <h1
                    className="min-w-0 truncate text-[17px] font-semibold tracking-tight text-foreground"
                    title={hostname}
                >
                    {hostname}
                </h1>
            </div>
            <Card>

                <CardBody className="min-h-[24rem]">
                    {tab === "overview" ? <OverviewTab serverId={serverId} seed={seed} /> : null}
                    {tab === "domains" ? <DnsTab serverId={serverId} /> : null}
                    {tab === "mailboxes" ? <MailboxesTab serverId={serverId} /> : null}
                    {tab === "forwards" ? <ForwardsTab serverId={serverId} /> : null}
                    {tab === "sending" ? <SendingTab serverId={serverId} /> : null}
                    {tab === "rules" ? <RulesTab serverId={serverId} /> : null}
                    {tab === "reports" ? <ReportsTab serverId={serverId} /> : null}
                    {tab === "backups" ? <BackupsTab serverId={serverId} /> : null}
                </CardBody>
            </Card>
        </div>
    );
}

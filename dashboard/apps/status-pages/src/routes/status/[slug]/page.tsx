/**
 * A status page, as anybody with its address sees it. No session: only what
 * `publicStatusPage` lets out, and nothing at all for an unpublished page.
 */

import type { Metadata } from "next";
import { host } from "@polaris/app-host";
import { notFound } from "next/navigation";
import { publicStatusPage } from "../../../lib/public";
import { follows } from "../../../lib/subscriptions";
import { Subscribe } from "../../../screens/subscribe";
import { Locked, Shell, visit } from "../../../screens/visit";
import { Charts } from "../../../screens/charts";
import { periodOf, PERIODS } from "../../../model/metrics";
import { latencyCharts, metricCharts } from "../../../lib/metrics";
import { StatusView } from "../../../screens/status-view";

export const dynamic = "force-dynamic";

export async function generateMetadata({
    params
}: {
    params: Promise<Record<string, string | string[]>>;
}): Promise<Metadata> {
    const at = await visit((await params).slug);
    // A locked page says nothing about itself.
    if (!at?.open) return { robots: { index: false } };
    const feed = `/api/status-pages/feed/${at.slug}`;
    return {
        title: at.title,
        robots: { index: at.mode === "public" },
        // Feed readers find the feeds from the page's address.
        alternates:
            at.mode === "public"
                ? {
                      types: {
                          "application/rss+xml": `${feed}/rss`,
                          "application/atom+xml": `${feed}/atom`
                      }
                  }
                : undefined
    };
}

export default async function PublicStatusPage({
    params,
    searchParams
}: {
    params: Promise<Record<string, string | string[]>>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const at = await visit((await params).slug);
    if (!at) notFound();
    if (!at.open) return <Locked visit={at} />;
    const view = await publicStatusPage(at.slug);
    if (!view) notFound();
    // A period nobody asked for leaves each metric on its own.
    const asked = (await searchParams).period;
    const period = PERIODS.find((value) => value === asked) ?? null;
    const [user, mail, metrics, latency] = await Promise.all([
        host.session.guardedUser({ touch: false }),
        host.authMail.getAuthMailStatus(),
        metricCharts(at.slug, period),
        latencyCharts(at.slug, periodOf(asked, "day"))
    ]);
    const follow = view.subscribers ? (
        <Subscribe
            slug={at.slug}
            components={view.components.map(({ id, name }) => ({ id, name }))}
            email={mail.ready}
            signedIn={user !== null}
            following={user ? await follows(at.slug, user.id) : false}
        />
    ) : null;
    return (
        <Shell visit={at}>
            {at.look.analyticsKey ? (
                <script defer src="/analytics.js" data-key={at.look.analyticsKey} />
            ) : null}
            <StatusView
                view={view}
                t={at.t}
                locale={at.locale}
                follow={follow}
                base={`/status/${at.slug}`}
                timeZone={at.look.timezone || undefined}
            />
            <Charts
                metrics={metrics}
                latency={latency}
                period={period}
                base={`/status/${at.slug}`}
                t={at.t}
                locale={at.locale}
            />
        </Shell>
    );
}

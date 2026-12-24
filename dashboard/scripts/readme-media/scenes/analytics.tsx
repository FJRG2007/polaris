/** Analytics: a week of one website's visitors, where they came from and what they read. */

import { Chrome } from "../runtime/chrome";
import { ago, id } from "../fixtures/people";
import { defineScene, type SceneContext } from "../runtime/scene";
import {
    ANALYTICS_DEFAULTS,
    VISIT_RANGE_SPEC,
    reportVisits,
    type VisitEventRow,
    type VisitSessionRow
} from "@polaris/core";
import type { AnalyticsOverview } from "@/app/(app)/analytics/actions";
import { AnalyticsView } from "@/app/(app)/analytics/analytics-view";

const SITE = id("analytics-site", 1);
const RANGE = "7d";

/** The same numbers on every run: a fixed sequence instead of chance. */
function sequence(seed: number) {
    let state = seed;
    return () => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return state / 2_147_483_648;
    };
}

/** One of `options`, the earlier ones more often, as real traffic leans. */
function pick<T>(next: () => number, options: readonly T[]): T {
    return options[Math.floor(next() ** 1.6 * options.length)]!;
}

const PATHS = ["/", "/pricing", "/blog/launch-week", "/docs/getting-started", "/blog/self-hosting", "/about", "/docs/api", "/contact"];
const COUNTRIES = ["ES", "US", "DE", "MX", "GB", "FR", "AR", "NL", "JP", "BR"];
const BROWSERS = ["Chrome", "Safari", "Firefox", "Edge"];
const SYSTEMS = ["Windows", "macOS", "iOS", "Android", "Linux"];
const SOURCES: readonly [string, string | null][] = [
    ["direct", null],
    ["search", "google.com"],
    ["social", "news.example.com"],
    ["search", "duckduckgo.com"],
    ["referral", "blog.example.org"],
    ["social", "social.example.net"]
];

function traffic(ctx: SceneContext) {
    const next = sequence(7);
    const to = ctx.now;
    const from = to - VISIT_RANGE_SPEC[RANGE].ms;
    const sessions: VisitSessionRow[] = [];
    const events: VisitEventRow[] = [];
    for (let n = 0; n < 640; n++) {
        // Busier towards the end of the week, and in the day than at night.
        const day = Math.min(6, Math.floor(next() ** 0.7 * 7));
        const hour = 7 + Math.floor(next() * 15);
        const start = from + day * 86_400_000 + hour * 3_600_000 + Math.floor(next() * 3_600_000);
        if (start >= to) continue;
        const views = 1 + Math.floor(next() ** 2 * 5);
        const [referrerKind, referrerSource] = pick(next, SOURCES);
        const session: VisitSessionRow = {
            id: `visit-${n}`,
            startedAt: start,
            lastSeenAt: start + (views - 1) * 45_000,
            views,
            ip: null,
            browser: pick(next, BROWSERS),
            os: pick(next, SYSTEMS),
            device: next() < 0.62 ? "desktop" : "mobile",
            country: pick(next, COUNTRIES),
            language: null,
            screen: null,
            referrerKind,
            referrerSource,
            campaign: null,
            medium: null
        };
        sessions.push(session);
        for (let view = 0; view < views; view++)
            events.push({
                sessionId: session.id,
                at: Math.min(to - 1, start + view * 45_000),
                kind: "pageview",
                name: null,
                path: pick(next, PATHS)
            });
    }
    return { sessions, events, from, to };
}

function overview(ctx: SceneContext): AnalyticsOverview {
    const { sessions, events, from, to } = traffic(ctx);
    const report = reportVisits({ sessions, events, from, to, buckets: VISIT_RANGE_SPEC[RANGE].buckets });
    const site = {
        id: SITE,
        scopeType: "external" as const,
        scopeId: SITE,
        name: "www.example.com",
        hostnames: ["www.example.com"],
        publicKey: "fixture-site-key",
        trackerEnabled: true,
        rules: { excludedPaths: [], ignoredIps: [] }
    };
    return {
        site,
        range: RANGE,
        filters: [],
        view: { ...report, site, from, to, online: 6, source: "raw", unavailable: [], filtersIgnored: false },
        previous: { visitors: 512, views: 1_190, bounceRate: 0.46, avgVisitSec: 96 },
        recent: sessions
            .slice(-6)
            .reverse()
            .map((session, index) => ({
                id: session.id,
                ip: null,
                browser: session.browser,
                os: session.os,
                device: session.device,
                country: session.country,
                language: null,
                referrerKind: session.referrerKind,
                referrerSource: session.referrerSource,
                distinctId: null,
                views: session.views,
                startedAt: ago(ctx.now, 4 + index * 9),
                lastSeenAt: ago(ctx.now, 2 + index * 9),
                durationSec: (session.views - 1) * 45,
                lastPath: PATHS[index % PATHS.length]!
            })),
        settings: ANALYTICS_DEFAULTS,
        reports: [],
        canOperate: true,
        level: "own",
        canShare: true,
        shared: false,
        annotations: []
    };
}

export const analytics = defineScene({
    id: "analytics",
    app: "analytics",
    path: "/analytics",
    actions: (ctx) => ({
        listAnalyticsSitesAction: () => ({
            sites: [{ id: SITE, label: "www.example.com", scope: "external" }]
        }),
        getAnalyticsOverviewAction: () => overview(ctx)
    }),
    render: () => (
        <Chrome>
            <AnalyticsView
                scope="external"
                siteId={SITE}
                range={RANGE}
                canOperate
                seesPolaris
                canAdd
                tab="overview"
            />
        </Chrome>
    )
});

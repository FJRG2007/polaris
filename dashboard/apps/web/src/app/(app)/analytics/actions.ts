"use server";

/**
 * Analytics server actions.
 *
 * Every one resolves the site against the person asking (`siteAccess`) and checks
 * the level it needs before doing anything - a scope id in a URL is a request,
 * not a right. Reading takes `view`, changing the site takes `edit`.
 */

import { crawlersReport, type CrawlersReport } from "@/lib/analytics-crawlers";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { recordAudit } from "@/lib/audit-service";
import { requireApplicationAccess } from "@/lib/deploy-project-access";
import { siteOptionsFor } from "./site-options";
import { type SiteOption } from "./site-catalog";
import { requirePermission } from "@/lib/session";
import { scopeFor } from "@polaris/auth";
import { operatesAnalytics, requireAnalyticsReader, seesPolarisSite } from "./reader";
import { allows, siteAccess, siteScopeKey, type SiteAccess, type SiteLevel } from "./site-access";
import * as core from "@polaris/core";
import {
    getAnalyticsSettings,
    readAnalytics,
    recentVisits,
    rotateTrackerKey,
    setAnalyticsSettings,
    setSiteRules,
    setTrackerEnabled,
    type AnalyticsSiteView
} from "@/lib/analytics-service";
import * as reports from "@/lib/analytics-reports";
import * as surveys from "@/lib/analytics-surveys";
import * as lists from "@/lib/analytics-lists";
import * as alerts from "@/lib/analytics-alerts";
import * as shareLinks from "@/lib/analytics-share";
import * as lab from "@/lib/analytics-lab";
import * as recordings from "@/lib/analytics-recordings";
import * as trackerOptions from "@/lib/analytics-tracker-options";
import * as annotations from "@/lib/analytics-annotations";
import * as rejections from "@/lib/analytics-rejections";
import * as payments from "@/lib/analytics-revenue/service";
import { StripeError, stripeKeySchema } from "@/lib/analytics-revenue/stripe";
import { externalSiteSchema } from "./site-input";
import {
    createExternalSite,
    deleteExternalSite,
    externalSiteOwner,
    firstRecorded,
    updateExternalSite
} from "@/lib/analytics-service";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceKey } from "@/lib/i18n/types";

/** A reply in the reader's language. */
async function say(
    key: NamespaceKey<"analytics">,
    values?: Record<string, string>
): Promise<string> {
    return (await getTranslations("analytics"))(key, values);
}

const ANALYTICS_PATH = "/analytics";

const scopeSchema = z.object({
    scopeType: z.enum(["application", "polaris", "external"]),
    scopeId: z.string().max(64)
});

/** The caller's access to a scope, when it reaches `needed`; null otherwise. */
async function reach(
    input: unknown,
    needed: SiteLevel
): Promise<{ access: SiteAccess; userId: string; isOperator: boolean } | { error: string }> {
    const { user } = await requireAnalyticsReader();
    const scope = scopeSchema.safeParse(input);
    if (!scope.success) return { error: await say("errors.notMeasured") };
    const isOperator = await operatesAnalytics(user);
    const access = await siteAccess(user.id, isOperator, scope.data.scopeType, scope.data.scopeId);
    if (!access) return { error: await say("errors.notYoursToSee") };
    if (!allows(access.level, needed)) return { error: await say("errors.notYoursToChange") };
    return { access, userId: user.id, isOperator };
}

export interface AnalyticsOverview {
    readonly site: AnalyticsSiteView;
    readonly range: core.VisitRange;
    readonly filters: readonly core.VisitFilter[];
    readonly view: Awaited<ReturnType<typeof readAnalytics>>;
    /** The same totals over the window before, or null where it cannot be told. */
    readonly previous: reports.PeriodTotals | null;
    readonly recent: Awaited<ReturnType<typeof recentVisits>>;
    readonly settings: Awaited<ReturnType<typeof getAnalyticsSettings>>;
    readonly reports: readonly reports.SavedReport[];
    readonly canOperate: boolean;
    /** What this reader may do with the site. */
    readonly level: SiteLevel;
    /** Whether this reader may share the site: they configure the service. */
    readonly canShare: boolean;
    /** The site was shared with this reader. */
    readonly shared: boolean;
    /** Whether this reader may take the numbers out. */
    readonly canExport: boolean;
    /** Notes pinned inside the window, for the traffic chart. */
    readonly annotations: readonly annotations.AnnotationView[];
    /** Releases of the site's service inside the window, for the same chart. */
    readonly deploys: readonly annotations.DeployMark[];
}

/**
 * Everything this account can look at, for the picker in the header: the
 * services it reaches through their projects, and the ones handed to it.
 *
 * Asked for after the screen is drawn rather than resolved before it. It walks
 * every project, environment and service somebody can reach, which on a busy
 * instance is the slowest thing on the page.
 */
export async function listAnalyticsSitesAction(): Promise<{ sites: SiteOption[] }> {
    const { user, lent } = await requireAnalyticsReader();
    return { sites: await siteOptionsFor(user.id, lent) };
}

const sitePageSchema = z.object({
    cursor: z.string().max(400).nullish(),
    query: z.string().trim().max(120).optional()
});

/**
 * Every site this reader can open, a page at a time, for the Websites list: the
 * same reach as the picker, and Polaris itself for an operator.
 */
export async function pageAnalyticsSitesAction(
    input: unknown
): Promise<lists.Page<lists.SiteTableRow> | { error: string }> {
    const parsed = sitePageSchema.safeParse(input ?? {});
    if (!parsed.success) return { error: await say("errors.notMeasured") };
    const { user } = await requireAnalyticsReader();
    const { sites } = await listAnalyticsSitesAction();
    const rows: lists.SiteListRow[] = sites.map((site) => ({
        id: site.id,
        label: site.label,
        scope: site.scope ?? "application"
    }));
    const isOperator = await operatesAnalytics(user);
    const seesPolaris = await seesPolarisSite(user.id, isOperator);
    // i18n-ignore the product's name
    if (seesPolaris) rows.push({ id: "", label: "Polaris", scope: "polaris" });
    const page = lists.pageSites(rows, { cursor: parsed.data.cursor, query: parsed.data.query });
    return { next: page.next, rows: await siteTableRows(page.rows, user.id, isOperator) };
}

/** A site's stored addresses: a JSON list of strings, anything else read as none. */
function storedHostnames(raw: string): string[] {
    try {
        const parsed = z.array(z.string()).safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : [];
    } catch {
        return [];
    }
}

/** The runtime each service's Deploy project reports to Telemetry, in two queries. */
async function servicePlatforms(services: readonly string[]): Promise<Map<string, string>> {
    if (!services.length) return new Map();
    const apps = await prisma.application.findMany({
        where: { id: { in: [...services] } },
        select: { id: true, environment: { select: { projectId: true } } }
    });
    const projects = [...new Set(apps.map((app) => app.environment.projectId))];
    const reporting = await prisma.telemetryProject.findMany({
        where: { deployProjectId: { in: projects }, platform: { not: null } },
        select: { deployProjectId: true, platform: true },
        orderBy: { number: "asc" }
    });
    const byProject = new Map(reporting.map((row) => [row.deployProjectId, row.platform]));
    return new Map(
        apps.flatMap((app) => {
            const platform = byProject.get(app.environment.projectId);
            return platform ? [[app.id, platform] as const] : [];
        })
    );
}

/**
 * What the Websites table shows about one page of sites, in a fixed number of
 * queries whatever the page holds: their records, the services' domains, and the
 * people seen over the last day. Whether a service may be shared is asked per
 * service on the page, the same check its settings make.
 */
async function siteTableRows(
    page: readonly lists.SiteListRow[],
    userId: string,
    isOperator: boolean
): Promise<lists.SiteTableRow[]> {
    const services = page.filter((row) => row.scope === "application").map((row) => row.id);
    const external = page.filter((row) => row.scope === "external").map((row) => row.id);
    const or = [
        ...(services.length ? [{ scopeType: "application", scopeId: { in: services } }] : []),
        ...(external.length ? [{ scopeType: "external", scopeId: { in: external } }] : []),
        ...(page.some((row) => row.scope === "polaris")
            ? [{ scopeType: "polaris", scopeId: "" }]
            : [])
    ];
    const [records, domains, configurable] = await Promise.all([
        or.length
            ? prisma.analyticsSite.findMany({
                  where: { OR: or },
                  select: {
                      id: true,
                      scopeType: true,
                      scopeId: true,
                      hostnames: true,
                      trackerEnabled: true,
                      createdAt: true,
                      publicKey: true
                  }
              })
            : [],
        services.length
            ? prisma.domain.findMany({
                  where: { applicationId: { in: services }, enabled: true },
                  select: { applicationId: true, hostname: true },
                  take: 1000
              })
            : [],
        Promise.all(
            services.map((id) =>
                requireApplicationAccess(id, userId, "service.configure").then(
                    () => id,
                    () => null
                )
            )
        )
    ]);
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const seen = records.length
        ? await prisma.analyticsSession.groupBy({
              by: ["siteId"],
              where: {
                  siteId: { in: records.map((record) => record.id) },
                  lastSeenAt: { gte: since }
              },
              _count: { _all: true }
          })
        : [];
    const visitors = new Map(seen.map((row) => [row.siteId, row._count._all]));
    const platforms = await servicePlatforms(services);
    const owners = new Set(configurable.filter((id): id is string => id !== null));
    const limit = await scopeFor(userId, "analytics");
    return page.map((row) => {
        const record = records.find(
            (one) =>
                one.scopeType === row.scope &&
                one.scopeId === (row.scope === "polaris" ? "" : row.id)
        );
        const stored = record ? storedHostnames(record.hostnames) : [];
        const hostnames =
            row.scope === "application"
                ? domains
                      .filter((domain) => domain.applicationId === row.id)
                      .map((domain) => domain.hostname)
                : stored;
        const ownsExternal =
            row.scope === "external" &&
            (isOperator || externalSiteOwner(row.id) === userId.toLowerCase());
        // A limit decides on its own who may change or share a site it names.
        const manages = limit
            ?.get(siteScopeKey(row.scope, row.scope === "polaris" ? "" : row.id))
            ?.has("manage");
        const shareable = limit
            ? manages === true && record !== undefined
            : (row.scope === "application" && owners.has(row.id)) ||
              (row.scope === "external" && ownsExternal && record !== undefined) ||
              (row.scope === "polaris" && isOperator && record !== undefined);
        return {
            ...row,
            platform: platforms.get(row.id) ?? null,
            hostnames,
            trackerEnabled: record?.trackerEnabled ?? false,
            createdAt: record?.createdAt.toISOString() ?? null,
            visitors: record ? (visitors.get(record.id) ?? 0) : 0,
            publicKey: record?.publicKey ?? null,
            canEdit: limit ? row.scope === "external" && manages === true : ownsExternal,
            canShare: shareable,
            grantId: row.scope === "application" ? row.id : (record?.id ?? null)
        };
    });
}

/** A deployed service, as the guided setup offers it: what it answers on. */
export interface HostedService {
    readonly id: string;
    readonly label: string;
    readonly domains: readonly string[];
}

/**
 * The services this account can measure, with the domains each answers on, a page
 * at a time. A service without a domain is listed too - the setup says it needs
 * one before the edge log has anything to count.
 */
export async function pageHostedServicesAction(
    input: unknown
): Promise<lists.Page<HostedService> | { error: string }> {
    const parsed = sitePageSchema.safeParse(input ?? {});
    if (!parsed.success) return { error: await say("errors.notMeasured") };
    const { lent } = await requireAnalyticsReader();
    if (lent) return { rows: [], next: null };
    const { sites } = await listAnalyticsSitesAction();
    const services = sites.filter((site) => (site.scope ?? "application") === "application");
    const page = lists.pageSites(
        services.map((site) => ({ id: site.id, label: site.label, scope: "application" as const })),
        { cursor: parsed.data.cursor, query: parsed.data.query, limit: 25 }
    );
    const domains = page.rows.length
        ? await prisma.domain.findMany({
              where: { applicationId: { in: page.rows.map((row) => row.id) }, enabled: true },
              select: { applicationId: true, hostname: true },
              take: 500
          })
        : [];
    return {
        next: page.next,
        rows: page.rows.map((row) => ({
            id: row.id,
            label: row.label,
            domains: domains
                .filter((domain) => domain.applicationId === row.id)
                .map((domain) => domain.hostname)
        }))
    };
}

/** Add a site that is not served from here, measured by the tracker. */
export async function createExternalSiteAction(
    input: unknown
): Promise<
    { error: string } | { scopeId: string; publicKey: string; name: string; hostname: string }
> {
    const { user, lent } = await requireAnalyticsReader();
    // Somebody who only reads what was shared with them adds nothing of their own.
    if (lent) return { error: await say("errors.notYoursToChange") };
    const parsed = externalSiteSchema.safeParse(input);
    if (!parsed.success) return { error: await say("errors.siteInput") };
    const result = await createExternalSite(user.id, parsed.data.name, parsed.data.hostname);
    if ("refused" in result)
        return {
            error:
                result.refused === "taken"
                    ? await say("errors.siteTaken", { name: result.name })
                    : await say("errors.tooManySites")
        };
    const { site } = result;
    await recordAudit({
        actorId: user.id,
        action: "analytics.site.create",
        targetType: "analytics",
        targetId: site.id
    });
    revalidatePath(ANALYTICS_PATH);
    return {
        scopeId: site.scopeId,
        publicKey: site.publicKey,
        name: site.name,
        hostname: parsed.data.hostname
    };
}

/** Rename a site run elsewhere, or move it to another address. */
export async function updateExternalSiteAction(input: {
    scopeType: string;
    scopeId: string;
    site: unknown;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "own");
    if ("error" in reached) return reached;
    if (reached.access.site.scopeType !== "external")
        return { error: await say("errors.notYoursToChange") };
    const parsed = externalSiteSchema.safeParse(input.site);
    if (!parsed.success) return { error: await say("errors.siteInput") };
    const taken = await updateExternalSite(
        reached.access.site.id,
        parsed.data.name,
        parsed.data.hostname,
        reached.access.site.scopeId
    );
    if (taken !== null) return { error: await say("errors.siteTaken", { name: taken }) };
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.site.update",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    revalidatePath(ANALYTICS_PATH);
    return {};
}

/** Remove a site run elsewhere, with everything it recorded. */
export async function deleteExternalSiteAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "own");
    if ("error" in reached) return reached;
    if (reached.access.site.scopeType !== "external")
        return { error: await say("errors.notYoursToChange") };
    await deleteExternalSite(reached.access.site.id);
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.site.delete",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    revalidatePath(ANALYTICS_PATH);
    return {};
}

/**
 * The guided setup's last step: has anything arrived yet, and is the tracker the
 * one sending it. Asked again by the screen until it has.
 */
export async function checkInstallationAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<
    | { error: string }
    | { trackerEnabled: boolean; first: Awaited<ReturnType<typeof firstRecorded>> }
> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    return {
        trackerEnabled: reached.access.site.trackerEnabled,
        first: await firstRecorded(reached.access.site.id)
    };
}

export async function getAnalyticsOverviewAction(input: {
    scopeType: string;
    scopeId: string;
    range: string;
    filters?: string;
    compare?: string;
}): Promise<AnalyticsOverview | { error: string }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const range = core.visitRangeSchema.safeParse(input.range);
    if (!range.success) return { error: await say("errors.range") };
    const filters = core.parseVisitFilters(input.filters);
    const { access, isOperator: canOperate } = reached;

    const now = Date.now();
    const [view, recent, settings, saved] = await Promise.all([
        readAnalytics(access.site, range.data, now, filters),
        recentVisits(access.site.id, 25, { filters }),
        getAnalyticsSettings(),
        reports.listReports(access.site.id)
    ]);
    const [previous, notes, deploys] = await Promise.all([
        reports.previousPeriod(
            { siteId: access.site.id, from: view.from, to: view.to, filters },
            view.source,
            core.visitCompareSchema.parse(input.compare)
        ),
        annotations.annotationsBetween(access.site.id, view.from, view.to),
        annotations.deploysBetween(access.site, view.from, view.to)
    ]);
    return {
        site: access.site,
        range: range.data,
        filters,
        view,
        previous,
        recent,
        settings,
        reports: saved,
        canOperate,
        level: access.level,
        // Whoever owns a site may hand it on: a service's configurer, a site's
        // author, an operator for Polaris's own. A grant is never passed on.
        canShare: access.level === "own",
        canExport: access.canExport,
        shared: access.shared,
        annotations: notes,
        deploys
    };
}

// --- reports -------------------------------------------------------------------

const reportRequestSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("events") }),
    z.object({ kind: z.literal("properties"), name: z.string().trim().min(1).max(120) }),
    z.object({ kind: z.literal("revenue") }),
    z.object({ kind: z.literal("funnel"), definition: core.funnelDefinitionSchema }),
    z.object({ kind: z.literal("journey"), definition: core.journeyDefinitionSchema }),
    z.object({ kind: z.literal("goals") }),
    z.object({ kind: z.literal("experiment"), definition: core.experimentDefinitionSchema }),
    z.object({ kind: z.literal("surveys") }),
    z.object({ kind: z.literal("survey"), id: z.string().uuid() }),
    z.object({
        kind: z.literal("surveyAnswers"),
        id: z.string().uuid(),
        cursor: z.string().max(100).nullish()
    }),
    z.object({ kind: z.literal("retention") }),
    z.object({ kind: z.literal("sessions"), before: z.string().datetime().optional() }),
    z.object({ kind: z.literal("session"), id: z.string().trim().min(8).max(128) }),
    z.object({ kind: z.literal("sessionPage"), cursor: z.string().max(512).nullish() }),
    z.object({ kind: z.literal("sessionStats") }),
    z.object({
        kind: z.literal("sessionProperties"),
        key: z.string().trim().min(1).max(120).optional()
    }),
    z.object({
        kind: z.literal("breakdown"),
        dimension: z.enum(core.VISIT_DIMENSIONS),
        cursor: z.string().max(2048).nullish(),
        limit: z.number().int().min(1).max(200).optional()
    }),
    z.object({ kind: z.literal("realtime") }),
    z.object({ kind: z.literal("vitals") }),
    z.object({ kind: z.literal("crawlers") }),
    z.object({ kind: z.literal("peakHours"), timeZone: z.string().trim().min(1).max(64) }),
    z.object({ kind: z.literal("engagement") })
]);
export type AnalyticsReportRequest = z.infer<typeof reportRequestSchema>;

export type AnalyticsReportAnswer =
    | { kind: "events"; rows: reports.EventNameRow[] }
    | { kind: "properties"; name: string; rows: reports.EventPropertyRow[] }
    | {
          kind: "revenue";
          report: reports.RevenueReport;
          /** From the connected Stripe account; null without one, or for a reader who may
           *  not see it. */
          payments: payments.PaymentsReport | null;
      }
    | { kind: "funnel"; steps: reports.FunnelStep[] }
    | { kind: "journey"; rows: reports.JourneyRow[] }
    | {
          kind: "goals";
          total: number;
          results: (reports.GoalResult & { name: string; goal: core.GoalDefinition })[];
      }
    | { kind: "experiment"; results: core.VariantResult[]; mixed: number }
    | { kind: "surveys"; surveys: surveys.SurveyRow[] }
    | { kind: "survey"; counts: surveys.SurveyCount[] }
    | ({ kind: "surveyAnswers" } & Awaited<ReturnType<typeof surveys.surveyAnswerPage>>)
    | { kind: "retention"; cells: reports.RetentionCell[] }
    | { kind: "sessions"; rows: Awaited<ReturnType<typeof recentVisits>>; more: boolean }
    | {
          kind: "session";
          session: NonNullable<Awaited<ReturnType<typeof reports.sessionJourney>>> | null;
      }
    | { kind: "sessionPage"; rows: reports.SessionListRow[]; next: string | null }
    | { kind: "sessionStats"; stats: reports.SessionStats }
    | { kind: "sessionProperties"; key: string | null; rows: reports.SessionPropertyRow[] }
    | ({ kind: "breakdown"; dimension: core.VisitDimension } & lists.RankedList)
    | ({ kind: "realtime" } & lists.RealtimeSnapshot)
    | { kind: "vitals"; report: reports.VitalsReport }
    | { kind: "peakHours"; report: reports.PeakHoursReport }
    | { kind: "crawlers"; report: CrawlersReport }
    | { kind: "engagement"; report: reports.EngagementReport };

const SESSIONS_PAGE = 50;

/** Anything past the overview, asked for when its tab is opened. */
export async function runAnalyticsReportAction(input: {
    scopeType: string;
    scopeId: string;
    range: string;
    filters?: string;
    request: string;
}): Promise<AnalyticsReportAnswer | { error: string }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const range = core.visitRangeSchema.safeParse(input.range);
    if (!range.success) return { error: await say("errors.range") };
    let raw: unknown;
    try {
        raw = JSON.parse(input.request);
    } catch {
        return { error: await say("errors.report") };
    }
    const request = reportRequestSchema.safeParse(raw);
    if (!request.success) return { error: await say("errors.report") };

    const siteId = reached.access.site.id;
    const to = Date.now();
    const window: reports.ReportWindow = {
        siteId,
        from: to - core.VISIT_RANGE_SPEC[range.data].ms,
        to,
        filters: core.parseVisitFilters(input.filters)
    };
    const ask = request.data;
    switch (ask.kind) {
        case "events":
            return { kind: "events", rows: await reports.eventNames(window) };
        case "properties":
            return {
                kind: "properties",
                name: ask.name,
                rows: await reports.eventProperties(window, ask.name)
            };
        case "revenue":
            return {
                kind: "revenue",
                report: await reports.revenue(window),
                // The business's own books: for whoever works on the site, not for
                // everybody its traffic is shown to.
                payments: allows(reached.access.level, "edit")
                    ? await payments.paymentsReport(siteId, window.from, window.to)
                    : null
            };
        case "vitals":
            return { kind: "vitals", report: await reports.vitals(window) };
        case "crawlers":
            return { kind: "crawlers", report: await crawlersReport(window) };
        case "peakHours":
            return { kind: "peakHours", report: await reports.peakHours(window, ask.timeZone) };
        case "engagement":
            return { kind: "engagement", report: await reports.engagement(window) };
        case "funnel":
            return { kind: "funnel", steps: await reports.funnel(window, ask.definition) };
        case "journey":
            return { kind: "journey", rows: await reports.journeys(window, ask.definition) };
        case "goals": {
            const saved = (await reports.listReports(siteId)).filter(
                (report) => report.kind === "goal"
            );
            const list = saved.map((report) => ({
                id: report.id,
                goal: report.definition as core.GoalDefinition
            }));
            const answer = await reports.goals(window, list);
            return {
                kind: "goals",
                total: answer.total,
                results: answer.results.map((result, index) => ({
                    ...result,
                    name: saved[index]!.name,
                    goal: list[index]!.goal
                }))
            };
        }
        case "experiment": {
            const { counts, mixed } = await reports.experiment(window, ask.definition);
            return {
                kind: "experiment",
                results: core.compareVariants(counts, ask.definition.control),
                mixed
            };
        }
        case "surveys":
            return { kind: "surveys", surveys: await surveys.listSurveys(siteId) };
        case "survey":
        case "surveyAnswers": {
            const survey = await surveys.readSurvey(siteId, ask.id);
            if (!survey) return { error: await say("errors.survey") };
            if (ask.kind === "survey")
                return { kind: "survey", counts: await surveys.surveyCounts(survey) };
            return {
                kind: "surveyAnswers",
                ...(await surveys.surveyAnswerPage(survey, ask.cursor))
            };
        }
        case "retention":
            return { kind: "retention", cells: await reports.retention(window) };
        case "sessions": {
            const rows = await recentVisits(siteId, SESSIONS_PAGE + 1, {
                filters: window.filters,
                before: ask.before ? new Date(ask.before) : null
            });
            return {
                kind: "sessions",
                rows: rows.slice(0, SESSIONS_PAGE),
                more: rows.length > SESSIONS_PAGE
            };
        }
        case "session":
            return { kind: "session", session: await reports.sessionJourney(siteId, ask.id) };
        case "sessionPage":
            return { kind: "sessionPage", ...(await reports.sessionPage(window, ask.cursor)) };
        case "sessionStats":
            return { kind: "sessionStats", stats: await reports.sessionStats(window) };
        case "sessionProperties":
            return {
                kind: "sessionProperties",
                key: ask.key ?? null,
                rows: await reports.sessionProperties(window, ask.key)
            };
        case "breakdown":
            return {
                kind: "breakdown",
                dimension: ask.dimension,
                ...(await lists.rankedPage(window, ask.dimension, ask.cursor, ask.limit))
            };
        case "realtime":
            return {
                kind: "realtime",
                ...(await lists.realtimeSnapshot(siteId, window.filters, to))
            };
    }
}

export async function saveAnalyticsReportAction(input: {
    scopeType: string;
    scopeId: string;
    id?: string;
    report: unknown;
}): Promise<{ error?: string; id?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const report = core.analyticsReportSchema.safeParse(input.report);
    if (!report.success) return { error: await say("errors.report") };
    const id = input.id && /^[0-9a-f-]{36}$/i.test(input.id) ? input.id : undefined;
    const saved = await reports.saveReport(reached.access.site.id, reached.userId, report.data, id);
    if (!saved) return { error: await say(id ? "errors.report" : "errors.tooMany") };
    await recordAudit({
        actorId: reached.userId,
        action: id ? "analytics.report.update" : "analytics.report.create",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return { id: saved };
}

export async function deleteAnalyticsReportAction(input: {
    scopeType: string;
    scopeId: string;
    id: string;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    if (!/^[0-9a-f-]{36}$/i.test(input.id ?? "")) return { error: await say("errors.report") };
    await reports.deleteReport(reached.access.site.id, input.id);
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.report.delete",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return {};
}

// --- surveys ---------------------------------------------------------------------

export async function saveSurveyAction(input: {
    scopeType: string;
    scopeId: string;
    id?: string;
    survey: unknown;
}): Promise<{ error?: string; id?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const survey = core.surveyInputSchema.safeParse(input.survey);
    const id = z.string().uuid().optional().safeParse(input.id);
    if (!survey.success || !id.success) return { error: await say("errors.survey") };
    const siteId = reached.access.site.id;
    const saved = await surveys.saveSurvey(siteId, reached.userId, survey.data, id.data);
    if (!saved) return { error: await say(id.data ? "errors.survey" : "errors.tooManySurveys") };
    await recordAudit({
        actorId: reached.userId,
        action: id.data ? "analytics.survey.update" : "analytics.survey.create",
        targetType: "analytics",
        targetId: siteId
    });
    return { id: saved };
}

export async function deleteSurveyAction(input: {
    scopeType: string;
    scopeId: string;
    id: string;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    if (!z.string().uuid().safeParse(input.id).success) return { error: await say("errors.survey") };
    await surveys.deleteSurvey(reached.access.site.id, input.id);
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.survey.delete",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return {};
}

// --- the site itself -------------------------------------------------------------

export async function setTrackerEnabledAction(input: {
    scopeType: string;
    scopeId: string;
    enabled: boolean;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const { access, userId } = reached;
    await setTrackerEnabled(access.site.id, input.enabled === true);
    await recordAudit({
        actorId: userId,
        action: input.enabled ? "analytics.tracker.enable" : "analytics.tracker.disable",
        targetType: "analytics",
        targetId: access.site.id
    });
    revalidatePath(ANALYTICS_PATH);
    return {};
}

export async function rotateTrackerKeyAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<{ error?: string; publicKey?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const { access, userId } = reached;
    const publicKey = await rotateTrackerKey(access.site.id);
    await recordAudit({
        actorId: userId,
        action: "analytics.tracker.rotate",
        targetType: "analytics",
        targetId: access.site.id
    });
    revalidatePath(ANALYTICS_PATH);
    return { publicKey };
}

/** What a site never records: pages and addresses. */
export async function setSiteRulesAction(input: {
    scopeType: string;
    scopeId: string;
    rules: unknown;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const rules = core.analyticsSiteSettingsSchema.safeParse(input.rules);
    if (!rules.success) return { error: await say("errors.rules") };
    await setSiteRules(reached.access.site.id, rules.data);
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.site.rules",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return {};
}

/** Wipe a site's recorded history. Its key, settings and reports stay. */
export async function resetSiteDataAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    await reports.resetSiteData(reached.access.site.id);
    await recordings.resetSiteRecordings(reached.access.site.id);
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.site.reset",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    revalidatePath(ANALYTICS_PATH);
    return {};
}

/** Ingest and retention are instance-wide, so only an operator may change them. */
export async function setAnalyticsSettingsAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    if (!(await operatesAnalytics(user))) return { error: await say("errors.notYoursToChange") };
    const parsed = core.analyticsSettingsSchema.safeParse(input);
    if (!parsed.success) return { error: await say("errors.settings") };
    await setAnalyticsSettings(parsed.data);
    await recordAudit({
        actorId: user.id,
        action: "analytics.settings",
        targetType: "analytics",
        targetId: "global"
    });
    revalidatePath(ANALYTICS_PATH);
    return {};
}

// --- the reader's own alerts -------------------------------------------------------

const alertSettingsSchema = z.object({
    spikeVisitors: z.number().int().min(1).max(1_000_000).nullable(),
    dropVisitors: z.number().int().min(1).max(1_000_000).nullable(),
    digest: z.enum(alerts.ALERT_DIGESTS)
});

/** This reader's traffic alerts and summary on a site; anybody who can see it may ask. */
export async function getAlertSettingsAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<{ error?: string; settings?: alerts.AlertSettings }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    return { settings: await alerts.readAlertSettings(reached.access.site.id, reached.userId) };
}

export async function setAlertSettingsAction(input: {
    scopeType: string;
    scopeId: string;
    settings: unknown;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const parsed = alertSettingsSchema.safeParse(input.settings);
    if (!parsed.success) return { error: await say("alerts.invalid") };
    await alerts.writeAlertSettings(reached.access.site.id, reached.userId, parsed.data);
    return {};
}

// --- tracker options ----------------------------------------------------------------

export async function getTrackerOptionsAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<{ error?: string; options?: trackerOptions.TrackerOptions }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    return { options: await trackerOptions.readTrackerOptions(reached.access.site.id) };
}

export async function setTrackerOptionsAction(input: {
    scopeType: string;
    scopeId: string;
    options: unknown;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const parsed = trackerOptions.trackerOptionsSchema.safeParse(input.options);
    if (!parsed.success) return { error: await say("trackerOptions.invalid") };
    await trackerOptions.writeTrackerOptions(reached.access.site.id, parsed.data);
    // Heatmaps and replay on while the site refuses the script's beats could never fill:
    // switching either on also starts collecting.
    if ((parsed.data.heatmaps || parsed.data.replay) && !reached.access.site.trackerEnabled) {
        await setTrackerEnabled(reached.access.site.id, true);
        revalidatePath(ANALYTICS_PATH);
    }
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.site.tracker",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return {};
}

// --- lab performance ---------------------------------------------------------------

/** The site's Lighthouse audits and schedule. */
export async function getLabAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<{ error?: string; lab?: lab.LabOverview }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    return { lab: await lab.readLab(reached.access.site.id, reached.access.site.hostnames) };
}

/** Queue an audit of the site's home page now. Answers at once; the panel polls. */
export async function runLabCheckAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const queued = await lab.queueLabCheck(
        reached.access.site.id,
        reached.access.site.hostnames,
        "manual"
    );
    if ("refused" in queued) return { error: await say(`lab.${queued.refused}`) };
    return {};
}

const labFrequencySchema = z.enum(lab.LAB_FREQUENCIES);

export async function setLabFrequencyAction(input: {
    scopeType: string;
    scopeId: string;
    frequency: unknown;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const parsed = labFrequencySchema.safeParse(input.frequency);
    if (!parsed.success) return { error: await say("lab.invalid") };
    if (parsed.data !== "off" && !lab.labAvailable()) return { error: await say("lab.limited") };
    await lab.setLabFrequency(reached.access.site.id, parsed.data);
    return {};
}

// --- public links ------------------------------------------------------------------

/** A site's public links. Putting a site on the internet is its owner's call, so
 *  only an owner sees them. */
export async function listShareLinksAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<{ error?: string; links?: shareLinks.ShareLinkView[] }> {
    const reached = await reach(input, "own");
    if ("error" in reached) return reached;
    return { links: await shareLinks.listShareLinks(reached.access.site.id) };
}

export async function createShareLinkAction(input: {
    scopeType: string;
    scopeId: string;
    link: unknown;
}): Promise<{ error?: string; link?: shareLinks.ShareLinkView }> {
    const reached = await reach(input, "own");
    if ("error" in reached) return reached;
    const parsed = shareLinks.shareLinkInputSchema.safeParse(input.link);
    if (!parsed.success) return { error: await say("share.invalid") };
    const link = await shareLinks.createShareLink(
        reached.access.site.id,
        reached.userId,
        parsed.data
    );
    if (!link) return { error: await say("share.tooMany") };
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.share.create",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return { link };
}

export async function deleteShareLinkAction(input: {
    scopeType: string;
    scopeId: string;
    id: unknown;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "own");
    if ("error" in reached) return reached;
    const id = z.string().uuid().safeParse(input.id);
    if (!id.success || !(await shareLinks.deleteShareLink(reached.access.site.id, id.data))) {
        return { error: await say("share.gone") };
    }
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.share.delete",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return {};
}

// --- payments ----------------------------------------------------------------------

/** How long connecting waits for the first payments; the rest arrive behind it. */
const FIRST_PAYMENTS_MS = 12_000;

export async function paymentSourceAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<{ error?: string; source?: payments.PaymentSource | null }> {
    const reached = await reach(input, "own");
    if ("error" in reached) return reached;
    return { source: await payments.paymentSource(reached.access.site.id) };
}

/** Connect the site's Stripe account. Only its owner: the key opens the business's books. */
export async function connectPaymentsAction(input: {
    scopeType: string;
    scopeId: string;
    key: unknown;
}): Promise<{ error?: string; source?: payments.PaymentSource | null }> {
    const reached = await reach(input, "own");
    if ("error" in reached) return reached;
    const key = stripeKeySchema.safeParse(input.key);
    if (!key.success) return { error: await say("payments.problems.shape") };
    const siteId = reached.access.site.id;
    try {
        await payments.connectPayments(siteId, key.data);
    } catch (caught) {
        if (caught instanceof StripeError)
            return { error: await say(`payments.problems.${caught.problem}`) };
        throw caught;
    }
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.payments.connect",
        targetType: "analytics",
        targetId: siteId
    });
    const first = payments.syncPayments(siteId).catch((caught: unknown) => {
        console.error("polaris: a site's first payments could not be read:", caught);
    });
    await Promise.race([first, new Promise((done) => setTimeout(done, FIRST_PAYMENTS_MS))]);
    return { source: await payments.paymentSource(siteId) };
}

export async function disconnectPaymentsAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "own");
    if ("error" in reached) return reached;
    await payments.disconnectPayments(reached.access.site.id);
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.payments.disconnect",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return {};
}

// --- annotations -------------------------------------------------------------------

/** Pin a note to a moment on the site's chart. */
export async function createAnnotationAction(input: {
    scopeType: string;
    scopeId: string;
    annotation: unknown;
}): Promise<{ error?: string; annotation?: annotations.AnnotationView }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const parsed = annotations.annotationInputSchema.safeParse(input.annotation);
    if (!parsed.success) return { error: await say("annotations.invalid") };
    const annotation = await annotations.createAnnotation(
        reached.access.site.id,
        reached.userId,
        parsed.data
    );
    if (!annotation) return { error: await say("annotations.tooMany") };
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.annotation.create",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return { annotation };
}

export async function deleteAnnotationAction(input: {
    scopeType: string;
    scopeId: string;
    id: unknown;
}): Promise<{ error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const id = z.string().uuid().safeParse(input.id);
    if (!id.success || !(await annotations.deleteAnnotation(reached.access.site.id, id.data))) {
        return { error: await say("annotations.gone") };
    }
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.annotation.delete",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return {};
}

// --- turned-away beats -------------------------------------------------------------

/** Why beats for the site were turned away over the last 30 days. */
export async function getRejectionsAction(input: {
    scopeType: string;
    scopeId: string;
}): Promise<{ error?: string; rejections?: rejections.RejectionSummary[] }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    return { rejections: await rejections.rejectionSummary(reached.access.site.id) };
}

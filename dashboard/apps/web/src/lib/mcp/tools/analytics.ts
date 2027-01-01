/**
 * Analytics as tools an assistant can call: which sites are measured, one site's
 * figures for a window, and which AI crawlers read it.
 *
 * Every read is judged by `siteAccess`, the rule the Analytics screens and its API
 * use, and needs what that API needs: being able to take the numbers out. A key held
 * to one deploy project is refused. Addresses are never a breakdown here - they are
 * people, and no question about a site's traffic needs them.
 */

import { z } from "zod";
import { fenced } from "../fenced";
import * as core from "@polaris/core";
import { scopeFor } from "@polaris/auth";
import * as reports from "@/lib/analytics-reports";
import { readAnalytics } from "@/lib/analytics-service";
import { crawlersReport } from "@/lib/analytics-crawlers";
import { seesPolarisSite } from "@/app/(app)/analytics/own-site";
import { siteOptionsFor } from "@/app/(app)/analytics/site-options";
import { siteAccess, type SiteAccess } from "@/app/(app)/analytics/site-access";
import { McpRefusal, defineMcpTool, type McpCaller, type McpTool } from "../protocol";

interface Site {
    readonly id: string;
    readonly name: string;
    readonly scope: "application" | "external" | "polaris";
}

async function operates(caller: McpCaller): Promise<boolean> {
    return (
        caller.scopes.includes("system.manage") &&
        (await scopeFor(caller.userId, "analytics")) === null
    );
}

async function sitesOf(caller: McpCaller): Promise<Site[]> {
    if (caller.projectId)
        throw new McpRefusal(
            "This key is held to one deploy project; Analytics is read with a key of the account."
        );
    const [options, own] = await Promise.all([
        siteOptionsFor(caller.userId, null),
        operates(caller).then((operator) => seesPolarisSite(caller.userId, operator))
    ]);
    const sites: Site[] = options.map((option) => ({
        id: option.id,
        name: option.label,
        scope: option.scope ?? "application"
    }));
    return own ? [{ id: "polaris", name: "Polaris", scope: "polaris" }, ...sites] : sites;
}

/** The site a name or an id means, and what this caller may do with it. */
async function siteNamed(caller: McpCaller, wanted: string): Promise<SiteAccess> {
    const sites = await sitesOf(caller);
    // A service is listed as project / environment / service; its last part, when
    // only one site ends in it, is what a person calls it.
    const last = (site: Site) => site.name.split(" / ").at(-1) ?? site.name;
    const nameOf = (): Site => {
        const whole = core.pickByName(sites, wanted, (site) => site.name);
        const pick = whole.kind === "one" ? whole : core.pickByName(sites, wanted, last);
        if (pick.kind === "one") return pick.item;
        throw new McpRefusal(
            core.missedNameText(pick, wanted, "site", (one) => `${one.name} [${one.id}]`)
        );
    };
    const site = sites.find((one) => one.id === wanted) ?? nameOf();
    const access = await siteAccess(
        caller.userId,
        await operates(caller),
        site.scope,
        site.scope === "polaris" ? "" : site.id
    );
    if (!access) throw new McpRefusal("That site is not yours to see.");
    if (!access.canExport)
        throw new McpRefusal("You can see that site in Analytics, but not take its numbers out.");
    return access;
}

const siteField = z.string().trim().min(1).max(300).describe("The site's name or id.");
const rangeField = core.visitRangeSchema
    .default("7d")
    .describe("How far back to look, counted from now.");

const sitesInput = z.object({});

const sitesTool: McpTool<z.infer<typeof sitesInput>> = {
    name: "analytics_sites",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "List measured sites",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "The sites whose visits you can read in Analytics: your deployed services, websites you added by hand, and the ones shared with you.",
    input: sitesInput,
    category: "development",
    scope: "deploy.manage",
    readOnly: true,
    textIsComplete: true,
    async run(_input, caller) {
        const sites = await sitesOf(caller);
        return {
            text: sites.map((site) => `${site.name}  [${site.id}]`).join("\n") || "No sites yet.",
            structured: { sites }
        };
    }
};

/** What a breakdown may be by: everything a person can be asked about but the address. */
const DIMENSIONS = core.VISIT_DIMENSIONS.filter(
    (dimension): dimension is Exclude<core.VisitDimension, "ip"> => dimension !== "ip"
) as [Exclude<core.VisitDimension, "ip">, ...Exclude<core.VisitDimension, "ip">[]];

const percent = (rate: number | null) => (rate === null ? "unknown" : `${Math.round(rate * 100)} %`);
const seconds = (value: number | null) => (value === null ? "unknown" : `${Math.round(value)} s`);

const readInput = z.object({
    site: siteField,
    range: rangeField,
    breakdowns: z
        .array(z.enum(DIMENSIONS))
        .max(6)
        .default(["path", "referrer", "country"])
        .describe("What to rank visits by; the top ten of each."),
    filters: z
        .array(core.visitFilterSchema)
        .max(10)
        .default([])
        .describe(
            'Only the visits that match, e.g. [{"dimension":"country","value":"ES"}]. Not available past 31 days.'
        )
});

const readTool: McpTool<z.infer<typeof readInput>> = {
    name: "analytics_read",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Read a site's visits",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "One site's visitors, views, bounce rate and time per visit over a window, against the window before it, with the pages, sources, countries, browsers and so on that you ask for. The same numbers the Analytics screen shows.",
    input: readInput,
    category: "development",
    scope: "deploy.manage",
    readOnly: true,
    textIsComplete: true,
    async run(input, caller) {
        const { site } = await siteNamed(caller, input.site);
        const view = await readAnalytics(site, input.range, Date.now(), input.filters);
        const before = await reports.previousPeriod(
            { siteId: site.id, from: view.from, to: view.to, filters: input.filters },
            view.source,
            "previous"
        );
        const breakdowns = input.breakdowns.map((dimension) => ({
            dimension,
            // The daily totals past a month do not keep every one of them.
            kept: !view.unavailable.includes(dimension),
            rows: view.breakdowns[dimension].slice(0, 10)
        }));
        const { overview } = view;
        const window = `${new Date(view.from).toISOString()} to ${new Date(view.to).toISOString()}`;
        const ranked = breakdowns.map(({ dimension, kept, rows }) => {
            if (!kept) return `${dimension}: not kept past 31 days`;
            const lines = rows.map((row) => `  ${row.key || "(none)"}: ${row.visitors} visitors, ${row.views} views`);
            return `${dimension}:\n${lines.join("\n") || "  nothing"}`;
        });
        return {
            text: [
                `${site.name}, ${window}`,
                `${overview.visitors} visitors, ${overview.sessions} visits, ${overview.views} views, bounce ${percent(overview.bounceRate)}, ${seconds(overview.avgVisitSec)} per visit. On it now: ${view.online}.`,
                before
                    ? `The window before: ${before.visitors} visitors, ${before.views} views, bounce ${percent(before.bounceRate)}, ${seconds(before.avgVisitSec)} per visit.`
                    : "",
                view.filtersIgnored ? "The filters were not applied: past 31 days they cannot be." : "",
                ranked.length ? fenced(ranked.join("\n"), "What visitors' browsers sent.") : ""
            ]
                .filter(Boolean)
                .join("\n"),
            structured: {
                site: { id: site.id, name: site.name },
                from: new Date(view.from).toISOString(),
                to: new Date(view.to).toISOString(),
                online: view.online,
                overview,
                previous: before,
                filtersIgnored: view.filtersIgnored,
                breakdowns
            }
        };
    }
};

const crawlersInput = z.object({ site: siteField, range: rangeField });

const crawlersTool: McpTool<z.infer<typeof crawlersInput>> = {
    name: "analytics_crawlers",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Read which AI crawlers visit a site",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Which AI companies' crawlers read a site over a window, how many times, how many of those were blocked, and the pages they read most.",
    input: crawlersInput,
    category: "development",
    scope: "deploy.manage",
    readOnly: true,
    textIsComplete: true,
    async run(input, caller) {
        const { site } = await siteNamed(caller, input.site);
        const to = Date.now();
        const from = to - core.VISIT_RANGE_SPEC[input.range].ms;
        const report = await crawlersReport({ siteId: site.id, from, to });
        if (report.crawlers.length === 0)
            return {
                text: `No AI crawler has read ${site.name} in that window.`,
                structured: { ...report }
            };
        const crawlers = report.crawlers.map(
            (row) =>
                `  ${row.label}${row.owner ? ` (${row.owner})` : ""}: ${row.reads} reads, ${row.blocked} blocked, last on ${row.lastDay}`
        );
        const pages = report.pages.slice(0, 20).map((page) => `  ${page.path}: ${page.reads} reads`);
        return {
            text: `${site.name}\n${fenced(`Crawlers:\n${crawlers.join("\n")}\nPages:\n${pages.join("\n") || "  nothing"}`, "What the crawlers asked for.")}`,
            structured: { ...report }
        };
    }
};

export const ANALYTICS_TOOLS: readonly McpTool<never>[] = [
    defineMcpTool(sitesTool),
    defineMcpTool(readTool),
    defineMcpTool(crawlersTool)
];

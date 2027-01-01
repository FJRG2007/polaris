/**
 * The sections of a telemetry project, as the rail lists them.
 *
 * Their own module rather than a constant inside the view, for the same reason
 * Deploy's are: they are data and the view is not, and reaching them through it
 * would drag the actions, the session and the database in behind a list of four
 * strings.
 *
 * The shape of this screen used to be a dropdown with everything stacked under
 * it - the address to copy, the rules about who may report, and the list of
 * faults - so the two settings were in front of somebody every time they came to
 * read a stack trace, and the list they came for started halfway down. A project
 * is a thing you go into, so it has an inside.
 */

import { Activity, BellRing, Bug, ChartLine, Combine, Filter, Gauge, KeyRound, Layers, Settings, ShieldCheck, Tag, Waypoints, type LucideIcon } from "lucide-react";

export interface Section {
    /** What it is called in the URL. Short and stable: it ends up in links
     *  people send each other. */
    readonly key: string;
    /** In English; drawn as `sections.<key>.label` and `.hint` in the reader's words. */
    readonly label: string;
    readonly icon: LucideIcon;
    readonly hint: string;
    /** Open to somebody the project was shared with to read: the faults and
     *  what they say, never the settings. */
    readonly readOnly?: boolean;
}

export const SECTIONS: readonly Section[] = [
    // i18n-ignore these labels and hints are drawn as telemetry.sections.<key>
    { key: "issues", label: "Issues", icon: Bug, hint: "What is failing, and how often", readOnly: true },
    {
        key: "events",
        label: "Events", // i18n-ignore
        icon: Activity,
        hint: "Every report as it arrived, newest first", // i18n-ignore
        readOnly: true
    },
    {
        key: "performance",
        label: "Performance", // i18n-ignore
        icon: Gauge,
        hint: "Which pages and requests are slower than they should be", // i18n-ignore
        readOnly: true
    },
    {
        key: "traces",
        label: "Traces", // i18n-ignore
        icon: Waypoints,
        hint: "What one request did, step by step, in every service", // i18n-ignore
        readOnly: true
    },
    {
        key: "metrics",
        label: "Metrics", // i18n-ignore
        icon: ChartLine,
        hint: "The numbers your application counts, in charts", // i18n-ignore
        readOnly: true
    },
    {
        key: "releases",
        label: "Releases", // i18n-ignore
        icon: Tag,
        hint: "The builds that reported, and their issues", // i18n-ignore
        readOnly: true
    },
    {
        key: "environments",
        label: "Environments", // i18n-ignore
        icon: Layers,
        hint: "Where the events came from, and their issues", // i18n-ignore
        readOnly: true
    },
    {
        key: "grouping",
        label: "Grouping", // i18n-ignore
        icon: Combine,
        hint: "Which events are one issue, and whose it is" // i18n-ignore
    },
    {
        key: "inbound",
        label: "Filters", // i18n-ignore
        icon: Filter,
        hint: "What is turned away, and the monthly quota" // i18n-ignore
    },
    {
        key: "alerts",
        label: "Alerts", // i18n-ignore
        icon: BellRing,
        hint: "Who hears about new, frequent and returning issues" // i18n-ignore
    },
    {
        key: "client",
        label: "Client", // i18n-ignore
        icon: KeyRound,
        hint: "The address to point a reporter at" // i18n-ignore
    },
    {
        key: "reporters",
        label: "Reporters", // i18n-ignore
        icon: ShieldCheck,
        hint: "Who is allowed to report into this project" // i18n-ignore
    },
    // i18n-ignore
    { key: "settings", label: "Settings", icon: Settings, hint: "How long events are kept" }
];

/** What a project opens on. The faults, because that is what somebody came for;
 *  everything else here is configured once and read never. */
export const DEFAULT_SECTION = "issues";

/**
 * The section a link is asking for, or the default.
 *
 * Validated rather than trusted: the value comes out of a URL, it is used to
 * choose what to render, and a link with a typo in it should land on the issues
 * rather than on a blank frame with a lit rail entry.
 */
export function sectionFor(value: string | null | undefined): string {
    const wanted = (value ?? "").trim().toLowerCase();
    return SECTIONS.some((section) => section.key === wanted) ? wanted : DEFAULT_SECTION;
}

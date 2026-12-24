/**
 * The addresses of Telemetry's screens. Each section of a project is a real
 * route, so a link somebody sends lands on what they were looking at.
 *
 *   /telemetry                                  every project
 *   /telemetry/issues                           every issue, across projects
 *   /telemetry/<project>                        a project's issues
 *   /telemetry/<project>/issues/<issue>         one issue
 *   /telemetry/<project>/<section>[/<id>]       events, releases, setup...
 */

import { DEFAULT_SECTION, sectionFor } from "./project-sections";
import { ISSUE_SORTS, DEFAULT_QUERY, type IssueSort } from "@/lib/telemetry/issue-query";

export const PROJECTS_HREF = "/telemetry";
export const ISSUES_HREF = "/telemetry/issues";

export function projectHref(projectId: string, section?: string, id?: string | null): string {
    const base = `/telemetry/${encodeURIComponent(projectId)}`;
    if (!section || (section === DEFAULT_SECTION && !id)) return base;
    return id ? `${base}/${section}/${encodeURIComponent(id)}` : `${base}/${section}`;
}

export function issueHref(projectId: string, issueId: string): string {
    return projectHref(projectId, DEFAULT_SECTION, issueId);
}

/**
 * The section and the item a project address is open on, read from the path.
 *
 * The project's frame is a layout, so it stays on screen while the reader moves
 * between sections, and a layout is not handed the segments under it: this is
 * how the frame knows which section to light and draw without waiting on the
 * server to render a page for it.
 */
export function projectRouteOf(pathname: string): { section: string; itemId: string | null } {
    const [, , , section, item] = pathname.split("/");
    return { section: sectionFor(section), itemId: item ? decodeSegment(item) : null };
}

function decodeSegment(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/** The search and order a URL carries, or the defaults. */
export function searchFrom(params: { query?: string | null; sort?: string | null }): {
    query: string;
    sort: IssueSort;
} {
    const query = typeof params.query === "string" ? params.query.slice(0, 500) : DEFAULT_QUERY;
    const sort = (ISSUE_SORTS as readonly string[]).includes(params.sort ?? "")
        ? (params.sort as IssueSort)
        : "lastSeen";
    return { query, sort };
}

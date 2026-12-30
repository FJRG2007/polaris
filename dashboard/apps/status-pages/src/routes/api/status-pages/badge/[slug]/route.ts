/**
 * `GET /api/status-pages/badge/<slug>?type=status|uptime|latency&component=`:
 * an SVG badge for the page, or for one of its components.
 */

import { statusCatalogs } from "../../../../../../messages";
import { STATE_COLOR, BADGE_KINDS, badgeSvg, type BadgeKind } from "../../../../../model/embed";

import { openView, shared } from "../../../../../lib/open-view";

export async function GET(
    request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
    const { slug } = (await context.params) as { slug?: string };
    const view = await openView(slug);
    if (view instanceof Response) return view;
    const query = new URL(request.url).searchParams;
    const id = query.get("component");
    const component = id ? view.components.find((entry) => entry.id === id) : null;
    if (id && !component) return new Response(null, { status: 404 });
    const asked = query.get("type") as BadgeKind;
    const kind = BADGE_KINDS.includes(asked) ? asked : "status";
    const t = statusCatalogs.translator("en-US", "statusPages");
    const state = component?.state ?? view.state;
    const figures = component ? [component] : view.components;
    const average = (values: (number | null)[]) => {
        const known = values.filter((value): value is number => value !== null);
        return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
    };
    const uptime = average(figures.map((entry) => entry.uptime));
    const latency = average(figures.map((entry) => entry.latencyMs));
    const message =
        kind === "uptime"
            ? uptime === null
                ? t("public.noData")
                : `${Math.floor(uptime * 100) / 100}%`
            : kind === "latency"
              ? latency === null
                  ? t("public.noData")
                  : `${Math.round(latency)} ms`
              : t(`state.${state}`);
    const label = component?.name ?? view.title;
    return new Response(badgeSvg(label, message, STATE_COLOR[state]), {
        headers: shared("image/svg+xml; charset=utf-8")
    });
}

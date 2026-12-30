/**
 * The pages of one router (/router/equipment/<id>/<section>). Each is its own
 * route, so a section reads only what it shows and can be linked to; a new one
 * is one more line here and a page that renders it.
 *
 * `overview` is the page the router always opened on (`/router/equipment/<id>`).
 */

export const ROUTER_SECTIONS = [
    { id: "overview", segment: "" },
    { id: "internet", segment: "internet" },
    { id: "networks", segment: "networks" },
    { id: "dns", segment: "dns" },
    { id: "system", segment: "system" },
    { id: "connections", segment: "connections" },
    { id: "log", segment: "log" }
] as const;

export type RouterSectionId = (typeof ROUTER_SECTIONS)[number]["id"];

/** Where a router's page is; no section is its overview. */
export function routerPath(routerId: string, section: RouterSectionId = "overview"): string {
    const segment = ROUTER_SECTIONS.find((one) => one.id === section)?.segment ?? "";
    const base = `/router/equipment/${encodeURIComponent(routerId)}`;
    return segment ? `${base}/${segment}` : base;
}

/**
 * The shape of every public API address: `/<app>/v1/...` on the API's own
 * hostname, `/api/<app>/v1/...` on the dashboard's.
 *
 * The routes on disk keep the addresses they were first published under
 * (`/api/v1/...` and a few beside it), which keep answering for ever. The new
 * address is a rewrite onto them (`next.config.mjs`, held to this table by a
 * test), never a redirect: a client that follows one drops its Authorization
 * header or its body.
 *
 * Pure, with no imports: the edge middleware reads it.
 */

/** The apps that have a public API, and the name each takes in an address. */
export const API_APPS = ["polar", "code", "deploy", "mail-server", "vpn", "analytics", "automations", "account"] as const;
export type ApiApp = (typeof API_APPS)[number];

export interface ApiAlias {
    readonly app: ApiApp;
    /** The address after the API hostname; on the dashboard's it follows `/api`. */
    readonly path: string;
    /** The route that answers it, as it was first published. */
    readonly route: string;
}

const under = (app: ApiApp, prefix: string, route: string, names: readonly string[]): ApiAlias[] =>
    names.map((name) => ({ app, path: `/${app}/${prefix}/${name}`, route: `${route}/${name}` }));

/** Each alias covers its path and everything under it. */
export const API_ALIASES: readonly ApiAlias[] = [
    // Polar's gateway, URL tokens (`t`) included.
    ...under("polar", "v1", "/api/v1", ["chat", "completions", "messages", "responses", "models", "embeddings", "images", "audio", "usage", "t", "apps"]),
    // The agents on a watch.
    ...under("polar", "v1", "/api/v1", ["watch"]),
    { app: "polar", path: "/polar/v1beta", route: "/api/v1beta" },
    { app: "polar", path: "/polar/ollama", route: "/api/ollama" },
    ...under("code", "v1", "/api/v1", ["sessions", "environments"]),
    ...under("deploy", "v1", "/api/v1/deploy", ["ci-token", "deployments", "domains", "environments", "projects", "services", "variables"]),
    ...under("deploy", "v1", "/api/v1", ["store", "tunnels"]),
    ...under("mail-server", "v1", "/api/v1", ["email"]),
    ...under("vpn", "v1", "/api/v1/vpn", ["connect"]),
    ...under("analytics", "v1", "/api/v1/analytics", ["events", "identify", "stats"]),
    ...under("account", "v1", "/api/v1", ["me"]),
    ...under("account", "v1", "/api", ["cli/session"]),
    ...under("automations", "v1", "/api", ["alerts"])
];

const covers = (prefix: string, pathname: string): boolean => pathname === prefix || pathname.startsWith(`${prefix}/`);

/** The route an address after the API hostname (`/polar/v1/models`) is answered
 *  by, or null when it is not one. */
export function aliasedRoute(pathname: string): string | null {
    const alias = API_ALIASES.find((entry) => covers(entry.path, pathname));
    return alias ? alias.route + pathname.slice(alias.path.length) : null;
}

/** A requested path as the route on disk spells it, whichever shape was called.
 *  Anything else is returned as it is. */
export function canonicalApiPath(pathname: string): string {
    return aliasedRoute(pathname.startsWith("/api/") ? pathname.slice(4) : pathname) ?? pathname;
}

/**
 * The address to show for a route: `/polar/v1/models` on the API's own hostname,
 * `/api/polar/v1/models` on the dashboard's. A route with no app (MCP, an
 * installed app's own) keeps its path.
 */
export function publicApiPath(route: string, ownHost: boolean): string {
    const alias = API_ALIASES.find((entry) => covers(entry.route, route));
    if (!alias) return route;
    const path = alias.path + route.slice(alias.route.length);
    return ownHost ? path : `/api${path}`;
}

/** What the new addresses are built on: the API's own hostname when it has one,
 *  else `/api` on the dashboard's. */
export function apiRoot(apiHost: string | null, dashboardOrigin: string): string {
    return apiHost ? apiHost.replace(/\/+$/, "") : `${dashboardOrigin.replace(/\/+$/, "")}/api`;
}

/** The full public address of a route. */
export function publicApiUrl(route: string, apiHost: string | null, dashboardOrigin: string): string {
    return `${(apiHost ?? dashboardOrigin).replace(/\/+$/, "")}${publicApiPath(route, Boolean(apiHost))}`;
}

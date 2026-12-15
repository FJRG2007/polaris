/**
 * What no deployed app is ever allowed to answer, whatever the app does.
 *
 * A container that was built from a repository tends to carry things that were
 * never meant to be served: the repository's own metadata, an environment file, a
 * database dump or an archive left in the web root, source maps, the server status
 * page of the web server in front of it. Each is one request away from anybody who
 * guesses the name, and each answers 200 on a static host with no configuration.
 *
 * The edge answers these paths itself, before the app is asked, on every routed
 * hostname. It is a router of its own at a higher rank than the app's routers,
 * pointing at the edge's built-in handler that serves nothing, so it needs no
 * container, no image and no setup, and it reaches an existing install with its
 * next route publish. The source-map response headers are removed by a middleware
 * shared by every route.
 *
 * Pure: the strings are asserted in a test.
 */

/**
 * The paths refused, as one case-insensitive RE2 expression over the request path.
 * `[.]` stands for a literal dot so nothing here needs a backslash in the rule.
 *
 * - repository metadata (`/.git`, `/.svn`, `/.hg`, `/.bzr`) at any depth
 * - environment and credential files (`.env`, `.env.local`, `.htpasswd`, `.npmrc`,
 *   `.netrc`, `.aws`) at any depth
 * - source maps (`*.map`), wherever they sit
 * - backups, dumps and archives in the web root (`/site.bak`, `/db.sql`, `/www.zip`)
 * - the web server's own status pages (`/server-status`, `/server-info`)
 */
export const EXPOSURE_DENY_PATH =
    "(?i)^(" +
    "(.*/)?[.](git|svn|hg|bzr)(/.*)?" +
    "|(.*/)?[.](env[^/]*|htpasswd|htaccess|npmrc|netrc|aws|ds_store)(/.*)?" +
    "|.*[.]map" +
    "|/[^/]+[.](bak|sql|zip|tar|tgz|old|orig|swp|dump|sqlite|sqlite3)" +
    "|/server-(status|info)(/.*)?" +
    ")$";

/** The response headers that point a browser at a source map. */
export const EXPOSURE_STRIPPED_HEADERS = ["SourceMap", "X-SourceMap"] as const;

/** The shared middleware that removes them from every response. */
export const EXPOSURE_HEADERS_MIDDLEWARE = "polaris-exposure-headers";

/** How far above its app router the deny router sits. */
export const EXPOSURE_RANK_BUMP = 50;

/** The built-in edge handler that answers without calling anything. */
export const EXPOSURE_DENY_SERVICE = "noop@internal";

/** The YAML definition of the shared header middleware. An empty value removes a header. */
export function exposureHeadersDefinition(): string {
    const headers = EXPOSURE_STRIPPED_HEADERS.map((name) => `          ${name}: ""`).join("\n");
    return `    ${EXPOSURE_HEADERS_MIDDLEWARE}:\n      headers:\n        customResponseHeaders:\n${headers}`;
}

/** The rule of the deny router: the route's own host (and prefix) plus a denied path. */
export function exposureRule(routeRule: string): string {
    return `${routeRule} && PathRegexp(\`${EXPOSURE_DENY_PATH}\`)`;
}

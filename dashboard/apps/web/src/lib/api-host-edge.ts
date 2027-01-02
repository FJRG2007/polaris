/**
 * The developer API's own hostname at the edge.
 *
 * One router for the name the owner chose in Domains, to the dashboard, with a
 * header that tells the middleware the request came in on it (`api-host.ts`). The
 * middleware decides what answers there; the edge only makes sure every request on
 * that name reaches it carrying the stamp, and a certificate for it the same way the
 * dashboard's own public names get one.
 *
 * Priority 105, in the scheme CLAUDE.md lays out: above the host-less path prefixes
 * at 100 (`/api/deploy/ws`, `/livekit`), which would otherwise answer on this name as
 * they do on every name and put an internal route on the public API's address, and
 * below the guarded call path at 110. The rule carries this one host, so the number
 * only ever ranks it against routes that would also match this host.
 */

import { getSetting } from "./setting-store";
import { API_HOST_HEADER } from "./api-host";
import { NO_ROUTES_FILE, wafProtectionsNeedGuard } from "@polaris/core";
import { resolvePolarisWaf } from "./waf-service";
import { encodeGuardRule } from "@polaris/core/waf";
import { writeDynamicFile } from "@/lib/traefik-dynamic";
import { dashboardOrigin, publicHostname, type DashboardWaf } from "./domain-edge";

/** Where the chosen hostname is stored. */
export const API_DOMAIN_KEY = "domain.api";
/** The name Polaris chose itself, to tell it from one an administrator typed. */
export const API_DOMAIN_DEFAULT_KEY = "domain.api.default";
/** Stored in place of a hostname once an administrator removes it. Not a public name,
 *  so everything that reads the hostname sees none. */
export const API_DOMAIN_REMOVED = "removed";

const FILE = "polaris-api.yml";
const ROUTER = "polaris-api";
export const API_HOST_PRIORITY = 105;
const STAMP = `${ROUTER}-stamp`;
const REDIRECT = `${ROUTER}-redirect-https`;
const WAF_CTX = `${ROUTER}-waf-ctx`;
const WAF_GUARD = `${ROUTER}-waf-guard`;

function guardUrl(): string {
    return process.env.POLARIS_EDGE_GUARD_URL ?? "http://polaris-edge-guard:8080";
}

/** The stored API hostname as the edge reads it, or null when none is set. */
export async function apiHostname(): Promise<string | null> {
    return publicHostname(await getSetting(API_DOMAIN_KEY));
}

/**
 * Render the edge config for the API hostname. Pure, so what the edge is asked to
 * serve can be asserted without a filesystem.
 *
 * Polaris's own firewall rule applies here as it does on the dashboard's public
 * names - its allowlist, blocklist, rule packs, custom rules and injection checks -
 * with one exception: the browser-integrity check. It refuses requests whose headers
 * do not look like a browser's, and every caller of an API is a program.
 */
export function renderApiHostConfig(host: string | null, waf?: DashboardWaf): string {
    if (!host) return NO_ROUTES_FILE;
    const rule = `Host(\`${host}\`)`;
    const allow = waf?.allow ?? [];
    const deny = waf?.deny ?? [];
    const rules = waf?.rules ?? [];
    const presets = waf?.presets ?? [];
    const sqlInjectionProtection = waf?.sqlInjectionProtection === true;
    const xssProtection = waf?.xssProtection === true;
    // Machines are who this address is for, so it never asks for a browser.
    const protections = waf?.protections ? { ...waf.protections, botFight: false } : undefined;

    // The stamp goes last, after anything that can refuse the request, and it is on
    // both routers so even the redirect off :80 is answered by nothing but the edge.
    const middlewares: string[] = [];
    const definitions: string[] = [
        `    ${STAMP}:`,
        "      headers:",
        "        customRequestHeaders:",
        `          ${API_HOST_HEADER}: "1"`,
        `    ${REDIRECT}:`,
        "      redirectScheme:",
        "        scheme: https",
        "        permanent: true"
    ];
    if (allow.length > 0) {
        const mw = `${ROUTER}-allow`;
        middlewares.push(mw);
        definitions.push(
            `    ${mw}:`,
            "      ipAllowList:",
            `        sourceRange: [${allow.map((entry) => `"${entry}"`).join(", ")}]`
        );
    }
    if (deny.length > 0 || presets.length > 0 || rules.length > 0 || sqlInjectionProtection || xssProtection || wafProtectionsNeedGuard(protections)) {
        middlewares.push(WAF_CTX, WAF_GUARD);
        definitions.push(
            `    ${WAF_CTX}:`,
            "      headers:",
            "        customRequestHeaders:",
            `          X-Polaris-Waf: "${encodeGuardRule({ deny, presets, rules, requireLogin: false, browserIntegrity: false, sqlInjectionProtection, xssProtection, protections, dashboard: true })}"`,
            `    ${WAF_GUARD}:`,
            "      forwardAuth:",
            `        address: "${guardUrl()}/authz"`
        );
    }
    const httpMiddlewares = [allow.length > 0 ? `${ROUTER}-allow` : null, REDIRECT].filter(
        (name): name is string => name !== null
    );

    return [
        "http:",
        "  routers:",
        `    ${ROUTER}:`,
        `      rule: "${rule}"`,
        "      entryPoints: [websecure]",
        `      priority: ${API_HOST_PRIORITY}`,
        `      service: ${ROUTER}`,
        `      middlewares: [${[...middlewares, STAMP].join(", ")}]`,
        "      tls:",
        "        certResolver: letsencrypt",
        `    ${ROUTER}-http:`,
        `      rule: "${rule}"`,
        "      entryPoints: [web]",
        `      priority: ${API_HOST_PRIORITY}`,
        `      service: ${ROUTER}`,
        `      middlewares: [${httpMiddlewares.join(", ")}]`,
        "  services:",
        `    ${ROUTER}:`,
        "      loadBalancer:",
        "        servers:",
        `          - url: "${dashboardOrigin()}"`,
        "  middlewares:",
        ...definitions,
        ""
    ].join("\n");
}

/**
 * Publish the API hostname to the edge, or withdraw it when none is set. Called with
 * the dashboard's own route, so it goes out on every occasion that one does - startup
 * above all, which is what repairs a dynamic directory that lost the file.
 *
 * Both reads before the write: a firewall rule that cannot be read is not replaced by
 * an open one, the file is left as it is.
 */
export async function syncApiHostRoute(): Promise<boolean> {
    try {
        const [host, waf] = await Promise.all([apiHostname(), resolvePolarisWaf()]);
        await writeDynamicFile(
            FILE,
            renderApiHostConfig(host, {
                allow: waf.allowLists[0] ?? [],
                deny: waf.deny,
                presets: waf.presets,
                rules: waf.rules,
                sqlInjectionProtection: waf.sqlInjectionProtection,
                xssProtection: waf.xssProtection,
                protections: waf.protections
            })
        );
        return true;
    } catch (error) {
        console.error(
            "polaris: publishing the API hostname failed:",
            error instanceof Error ? error.message : error
        );
        return false;
    }
}

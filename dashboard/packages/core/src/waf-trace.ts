/**
 * What a scope's protections would do with one request, check by check.
 *
 * The edge guard answers "yes" or "no" as fast as it can; this answers "because of
 * what", for somebody writing a rule. It walks the same checks in the same order with
 * the same functions, and the guard's own tests hold the two to the same answer.
 *
 * What depends on more than the request is only named: counting takes traffic, and a
 * login takes a person.
 */

import { ipAllowed } from "./cidr.js";
import { compileEndpoints, endpointAlwaysOpen } from "./waf-endpoints.js";
import { expandWafPresets } from "./waf-presets.js";
import { injectionFailure } from "./waf-injection.js";
import { browserIntegrityFailure } from "./waf-integrity.js";
import { ruleMatches, type WafRequestFacts } from "./waf-rules.js";
import { isPolarisOwnPath, isStaticAssetPath } from "./waf-own-paths.js";
import type { ResolvedWaf, WafSkipComponent } from "./schemas/deploy.js";
import {
    automationSign,
    crawlerKind,
    hotlinkedFrom,
    isLoginAttempt,
    rateLimitCounts
} from "./waf-protections.js";

/** The checks, in the order the edge makes them. */
export type WafTraceCheck =
    | "allowlist"
    | "denylist"
    | "custom"
    | "managed"
    | "injection"
    | "integrity"
    | "crawlers"
    | "hotlink"
    | "bots"
    | "certificate"
    | "address"
    | "login";

/** What a check did with the request. `passed` found nothing against it, `skipped` was
 *  stepped over by a rule above, `skip` is the rule that did so. */
export type WafTraceResult =
    "passed" | "skipped" | "block" | "challenge" | "allow" | "skip" | "login";

export interface WafTraceStep {
    readonly check: WafTraceCheck;
    readonly result: WafTraceResult;
    /** Position in `rules` of the custom rule that did it. */
    readonly rule?: number;
    /** What was found, in the words the edge logs. */
    readonly found?: string;
}

export interface WafTrace {
    /** What the visitor meets first. After a browser check, `steps` goes on as if it
     *  had been passed. */
    readonly outcome: "allow" | "block" | "challenge" | "login";
    readonly steps: readonly WafTraceStep[];
    /** The limits that would count this request. */
    readonly counts: readonly { readonly kind: "login" | "limit"; readonly name: string }[];
}

type Traced = Pick<
    ResolvedWaf,
    | "allowLists"
    | "deny"
    | "rules"
    | "presets"
    | "protections"
    | "requireLogin"
    | "browserIntegrity"
    | "sqlInjectionProtection"
    | "xssProtection"
>;

/** `dashboard` for Polaris's own address, whose own pages the packs never judge. */
export function traceWaf(waf: Traced, asked: WafRequestFacts, dashboard = false): WafTrace {
    const listed = compileEndpoints(waf.protections.endpoints).match(asked.method, asked.path);
    const facts: WafRequestFacts = { ...asked, label: () => listed.label || null };
    const steps: WafTraceStep[] = [];
    const skipped = new Set<WafSkipComponent>();
    const counts: { kind: "login" | "limit"; name: string }[] = [];
    let challenged = false;
    const end = (outcome: "allow" | "block" | "login"): WafTrace => ({
        outcome: challenged ? "challenge" : outcome,
        steps,
        counts
    });
    /** Notes a check that can only refuse; true when it did. */
    const refused = (
        check: WafTraceCheck,
        find: () => string | null,
        over?: WafSkipComponent
    ): boolean => {
        if (over && skipped.has(over)) {
            steps.push({ check, result: "skipped" });
            return false;
        }
        const found = find();
        steps.push(found === null ? { check, result: "passed" } : { check, result: "block", found });
        return found !== null;
    };

    const { ip } = facts;
    const { protections } = waf;
    if (waf.allowLists.length > 0) {
        const inside = Boolean(ip) && waf.allowLists.every((list) => ipAllowed(ip ?? "", list));
        if (refused("allowlist", () => (inside ? null : (ip ?? "")))) return end("block");
    }
    if (waf.deny.length > 0) {
        const denied = !ip || ipAllowed(ip, waf.deny);
        if (refused("denylist", () => (denied ? (ip ?? "") : null))) return end("block");
    }

    let matched = false;
    for (const [index, rule] of waf.rules.entries()) {
        if (!ruleMatches(rule, facts)) continue;
        matched = true;
        steps.push({ check: "custom", result: rule.action, rule: index });
        if (rule.action === "block" || rule.action === "allow") return end(rule.action);
        if (rule.action === "challenge") challenged = true;
        else for (const component of rule.skip ?? []) skipped.add(component);
        if (skipped.has("custom_rules")) break;
    }
    if (waf.rules.length > 0 && !matched) steps.push({ check: "custom", result: "passed" });

    const packs = expandWafPresets(waf.presets);
    if (packs.length > 0) {
        const spared =
            isStaticAssetPath(facts.path) || (dashboard && isPolarisOwnPath(facts.path));
        const hit = () =>
            (spared ? undefined : packs.find((rule) => ruleMatches(rule, facts)))?.name ?? null;
        if (refused("managed", hit, "managed_rules")) return end("block");
    }
    if (waf.sqlInjectionProtection || waf.xssProtection) {
        const found = () =>
            injectionFailure(
                { path: facts.path ?? "", query: facts.query || null, userAgent: facts.userAgent },
                { sql: waf.sqlInjectionProtection, xss: waf.xssProtection }
            );
        if (refused("injection", found, "injection_checks")) return end("block");
    }
    if (waf.browserIntegrity) {
        if (refused("integrity", () => browserIntegrityFailure(facts), "browser_integrity"))
            return end("block");
    }

    if (protections.crawlers.length > 0) {
        const kind = crawlerKind(facts.userAgent);
        const held =
            kind !== null && protections.crawlers.includes(kind) && facts.path !== "/robots.txt";
        if (refused("crawlers", () => (held ? kind : null), "bot_checks")) return end("block");
    }
    if (protections.hotlink) {
        const from = () => hotlinkedFrom(facts, protections.hotlinkAllow);
        if (refused("hotlink", from, "bot_checks")) return end("block");
    }
    if (protections.botFight) {
        const sign = skipped.has("bot_checks") ? null : automationSign(facts);
        if (sign !== null) {
            challenged = true;
            steps.push({ check: "bots", result: "challenge", found: sign });
        } else {
            steps.push({ check: "bots", result: skipped.has("bot_checks") ? "skipped" : "passed" });
        }
    }
    if (!skipped.has("rate_limits")) {
        const { loginLimit, loginPaths, rateLimits } = protections;
        if (loginLimit.enabled && isLoginAttempt(facts.method, facts.path, loginPaths))
            counts.push({ kind: "login", name: "" });
        for (const limit of rateLimits) {
            if (rateLimitCounts(limit, facts.method, facts.path))
                counts.push({ kind: "limit", name: limit.name });
        }
    }
    // A made-up request holds no certificate.
    if (protections.clientCert && !dashboard) {
        steps.push({ check: "certificate", result: "block" });
        return end("block");
    }
    if (waf.requireLogin) {
        steps.push({ check: "login", result: "login" });
        return end("login");
    }
    if (protections.knownOnly && protections.endpoints.length > 0) {
        const known = listed.known || endpointAlwaysOpen(facts.path);
        if (refused("address", () => (known ? null : (facts.path ?? "")))) return end("block");
    }
    return end("allow");
}

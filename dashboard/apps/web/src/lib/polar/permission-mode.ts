/**
 * How much Polar may do without asking: the person's permission mode, the
 * kinds of step they let run on their own, and the sites they trust or block.
 *
 * What the established agents converged on, and what this follows:
 *
 * - A small set of session-wide modes, switched from the composer (Claude
 *   Code's Shift+Tab; Goose's `/mode`; Gemini CLI's Ctrl+Y): Ask, Auto (only
 *   risky steps ask, like Goose's smart approval and Claude Code's auto) and
 *   Bypass (Claude Code's bypassPermissions, Cline's YOLO), with a warning.
 * - Per-kind auto-approve on top of the mode (Cline's categories, Continue's
 *   per-tool "Automatic").
 * - Domain rules with a wildcard for subdomains (Claude Code's
 *   `WebFetch(domain:...)`, OpenCode's patterns). A deny always wins over an
 *   allow, whatever the order (Claude Code: deny, then ask, then allow), and a
 *   saved "always" never overrides a deny (OpenCode).
 * - An administrator caps the mode (Claude Code's
 *   `disableBypassPermissionsMode`, Gemini CLI's `disableYoloMode`); the cap
 *   is applied on the server, so a client asking for more gets the cap.
 *
 * Pure and client-safe: the store is `permission-store.ts`, the chat's use of
 * it `permission-gate.ts`.
 */

import { z } from "zod";

export const PERMISSION_MODES = ["ask", "auto", "bypass"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
export const permissionModeSchema = z.enum(PERMISSION_MODES);

/** What a person who never chose reads, existing accounts included: only
 *  risky steps ask (the owner's choice for every account). */
export const DEFAULT_PERMISSION_MODE: PermissionMode = "auto";

const RANK: Record<PermissionMode, number> = { ask: 0, auto: 1, bypass: 2 };

/** The mode as it applies under a cap: never above it. */
export function clampMode(mode: PermissionMode, cap: PermissionMode): PermissionMode {
    return RANK[mode] <= RANK[cap] ? mode : cap;
}

export function modeAllowed(mode: PermissionMode, cap: PermissionMode): boolean {
    return RANK[mode] <= RANK[cap];
}

/** The lower of two caps. */
export function lowerCap(a: PermissionMode, b: PermissionMode): PermissionMode {
    return RANK[a] <= RANK[b] ? a : b;
}

/** The mode Shift+Tab moves to: the next one the cap allows, wrapping. */
export function nextMode(mode: PermissionMode, cap: PermissionMode): PermissionMode {
    const allowed = PERMISSION_MODES.filter((entry) => modeAllowed(entry, cap));
    const at = allowed.indexOf(mode);
    return allowed[(at + 1) % allowed.length] ?? DEFAULT_PERMISSION_MODE;
}

/** The kinds of step a person may let run without a card. */
export const AUTO_CATEGORIES = [
    "read_web",
    "open_browser",
    "file_read",
    "file_write",
    "run_commands",
    "send_messages"
] as const;
export type AutoCategory = (typeof AUTO_CATEGORIES)[number];
export const autoCategorySchema = z.enum(AUTO_CATEGORIES);

/** More rules than anybody adds by hand; bounds the read on every turn. */
export const DOMAIN_RULE_MOST = 500;

export const DOMAIN_EFFECTS = ["allow", "deny"] as const;
export type DomainEffect = (typeof DOMAIN_EFFECTS)[number];
/**
 * What a stored rule does: `allow` trusts the site for everything Polar does
 * on it, `read` only for the server reading its pages ("don't ask again" on a
 * page-read card, which never asked about acting in the person's browser),
 * `deny` blocks it.
 */
export type StoredEffect = DomainEffect | "read";

export interface DomainRule {
    /** `example.com`, or `*.example.com` for it and every subdomain. */
    pattern: string;
    effect: StoredEffect;
}

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * One stored form for a site the person typed or a call named: lowercase, no
 * scheme, path, port or trailing dot, `*.` kept as the only wildcard and only
 * in front. Null when it is not a host name with at least one dot, so `*`,
 * `com` and `*.com` cannot trust the whole web.
 */
export function normalizeDomainPattern(raw: string): string | null {
    let text = raw.trim().toLowerCase();
    if (!text || text.length > 260) return null;
    text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
    text = text.split(/[/?#]/)[0] ?? "";
    text = text.replace(/:\d+$/, "").replace(/\.$/, "");
    const wildcard = text.startsWith("*.");
    const host = wildcard ? text.slice(2) : text;
    const labels = host.split(".");
    if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return null;
    if (/^\d+$/.test(labels[labels.length - 1]!)) {
        // An IP address: exact only, never a wildcard over it.
        return wildcard || labels.length !== 4 ? null : host;
    }
    return wildcard ? `*.${host}` : host;
}

export const domainPatternSchema = z
    .string()
    .max(260)
    .transform((value, context) => {
        const pattern = normalizeDomainPattern(value);
        if (!pattern) {
            context.addIssue({ code: "custom", message: "not a site" });
            return z.NEVER;
        }
        return pattern;
    });

/** The host of an address, lowercase without port; null when it is not http(s). */
export function hostOfUrl(address: string): string | null {
    try {
        const url = new URL(address);
        if (url.protocol !== "https:" && url.protocol !== "http:") return null;
        return url.hostname.toLowerCase().replace(/\.$/, "") || null;
    } catch {
        return null;
    }
}

/** A site as a call names it (`x.com`, `x.com:8080`), as a bare host. */
export function bareHost(site: string): string | null {
    const host = site.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
    return host || null;
}

/** Whether a rule's pattern covers a host. */
export function domainMatches(pattern: string, host: string): boolean {
    if (pattern.startsWith("*.")) {
        const base = pattern.slice(2);
        return host === base || host.endsWith(`.${base}`);
    }
    return host === pattern;
}

/** What the rules say about a host: a deny anywhere wins over any allow. */
export function domainVerdict(
    rules: readonly DomainRule[],
    host: string | null,
    inBrowser = false
): DomainEffect | null {
    if (!host) return null;
    let allowed = false;
    for (const rule of rules) {
        if (!domainMatches(rule.pattern, host)) continue;
        if (rule.effect === "deny") return "deny";
        // A site trusted for reading lets the server read it, never act as
        // the person in their browser there.
        if (rule.effect === "allow" || !inBrowser) allowed = true;
    }
    return allowed ? "allow" : null;
}

/** What one call is, as the gate reads it. */
export interface CallKind {
    /** The kind a person can auto-approve it under; null for none. */
    category: AutoCategory | null;
    /** Writes, sends, buys, runs code or acts as the person: Auto asks. */
    risky: boolean;
    /** Sends, buys, deletes or touches a secret in the person's browser:
     *  asks in every mode but Bypass, whatever else says. */
    highRisk: boolean;
    /** The site it reaches, for the domain rules; null for none. */
    host: string | null;
    /** Runs in the person's own browser, signed in as them. */
    inBrowser?: boolean;
}

export interface PermissionState {
    mode: PermissionMode;
    categories: readonly AutoCategory[];
    rules: readonly DomainRule[];
}

/**
 * Whether `cap` lets auto-approved kinds and trusted sites apply. Both skip
 * the card for steps Auto would still ask about, so they reach past every cap
 * below Bypass; under one, only blocks (which only narrow) still apply.
 */
export function trustAllowed(cap: PermissionMode): boolean {
    return cap === "bypass";
}

/** `state` as `cap` lets it apply: the mode clamped, and trust dropped below Bypass. */
export function underCap(state: PermissionState, cap: PermissionMode): PermissionState {
    if (trustAllowed(cap)) return { ...state, mode: clampMode(state.mode, cap) };
    return {
        mode: clampMode(state.mode, cap),
        categories: [],
        rules: state.rules.filter((rule) => rule.effect === "deny")
    };
}

/**
 * The gate's answer for one call, before the tool's own rule:
 * - "deny": a domain rule blocks it; it is refused where it runs;
 * - "approved": it runs without a card;
 * - "ask": it shows the card, whatever the tool's own rule says;
 * - "own": the tool's own rule decides (grants, sites approved earlier).
 */
export type GateVerdict = "deny" | "approved" | "ask" | "own";

export function gateVerdict(state: PermissionState, kind: CallKind): GateVerdict {
    if (domainVerdict(state.rules, kind.host) === "deny") return "deny";
    if (state.mode === "bypass") return "approved";
    if (kind.highRisk) return "ask";
    if (kind.category && state.categories.includes(kind.category)) return "approved";
    // A trusted site covers what Polar does on it, the way an allowed site in
    // the browser did; what sends, buys or deletes was handled above.
    if (domainVerdict(state.rules, kind.host, kind.inBrowser) === "allow") return "approved";
    if (state.mode === "auto" && !kind.risky) return "approved";
    return "own";
}
